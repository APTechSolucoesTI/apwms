param(
    [string] $SdkDirectory = $(if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { $env:ANDROID_SDK_ROOT }),
    [string] $JavaHome = $env:JAVA_HOME,
    [string] $Keystore = $env:APWMS_ANDROID_KEYSTORE,
    [string] $KeyAlias = 'apwms-coletor',
    [string] $OutputPath = (Join-Path $PSScriptRoot 'dist\APWms-Coletor.apk')
)

$ErrorActionPreference = 'Stop'
if (!$SdkDirectory -or !$JavaHome -or !$Keystore -or !$env:APWMS_ANDROID_STOREPASS) {
    throw 'Informe Android SDK, JAVA_HOME, o keystore e APWMS_ANDROID_STOREPASS.'
}

$sdk = (Resolve-Path -LiteralPath $SdkDirectory).ProviderPath
$java = Join-Path (Resolve-Path -LiteralPath $JavaHome).ProviderPath 'bin'
$keyPath = (Resolve-Path -LiteralPath $Keystore).ProviderPath
$platform = Join-Path $sdk 'platforms\android-35\android.jar'
$tools = Join-Path $sdk 'build-tools\35.0.0'
if (!(Test-Path -LiteralPath (Join-Path $tools 'aapt2.exe'))) {
    # O ZIP oficial extraído sem sdkmanager usa o codinome do pacote na pasta.
    $tools = Join-Path $sdk 'build-tools\android-15'
}
if (!(Test-Path -LiteralPath $platform) -or !(Test-Path -LiteralPath (Join-Path $tools 'aapt2.exe'))) {
    throw 'Instale platforms;android-35 e build-tools;35.0.0 no Android SDK.'
}

function Invoke-BuildTool {
    param([string] $Command, [string[]] $Arguments)
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$(Split-Path -Leaf $Command) falhou com código $LASTEXITCODE." }
}

$output = [IO.Path]::GetFullPath($OutputPath)
$dist = Join-Path $PSScriptRoot 'dist'
$build = Join-Path $dist ('build-' + [guid]::NewGuid())
$outDir = Split-Path -Parent $output
New-Item -ItemType Directory -Force -Path $outDir, $build | Out-Null

try {
    $classes = Join-Path $build 'classes'
    $testClasses = Join-Path $build 'test-classes'
    $resources = Join-Path $build 'resources.zip'
    $generated = Join-Path $build 'generated'
    $unsigned = Join-Path $build 'unsigned.apk'
    $aligned = Join-Path $build 'aligned.apk'
    $signed = Join-Path $build 'signed.apk'
    $jar = Join-Path $build 'classes.jar'
    New-Item -ItemType Directory -Path $classes, $testClasses, $generated | Out-Null

    $navigationFiles = @(
        (Join-Path $PSScriptRoot 'src\br\com\aptechinfo\wms\coletor\CollectorNavigation.java'),
        (Join-Path $PSScriptRoot 'test\br\com\aptechinfo\wms\coletor\CollectorNavigationTest.java')
    )
    Invoke-BuildTool (Join-Path $java 'javac.exe') (@('-encoding', 'UTF-8', '--release', '11', '-d', $testClasses) + $navigationFiles)
    Invoke-BuildTool (Join-Path $java 'java.exe') @('-cp', $testClasses, 'br.com.aptechinfo.wms.coletor.CollectorNavigationTest')

    $aapt = Join-Path $tools 'aapt2.exe'
    Invoke-BuildTool $aapt @('compile', '--dir', (Join-Path $PSScriptRoot 'res'), '-o', $resources)
    Invoke-BuildTool $aapt @('link', '-I', $platform, '--manifest', (Join-Path $PSScriptRoot 'AndroidManifest.xml'), '--java', $generated, '-o', $unsigned, $resources)

    $source = @(Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'src'), $generated -Recurse -Filter '*.java' | ForEach-Object FullName)
    Invoke-BuildTool (Join-Path $java 'javac.exe') (@('-encoding', 'UTF-8', '--release', '11', '-classpath', $platform, '-d', $classes) + $source)
    Invoke-BuildTool (Join-Path $java 'jar.exe') @('cf', $jar, '-C', $classes, '.')
    Invoke-BuildTool (Join-Path $java 'java.exe') @('-cp', (Join-Path $tools 'lib\d8.jar'), 'com.android.tools.r8.D8', '--lib', $platform, '--min-api', '23', '--release', '--output', $build, $jar)
    Invoke-BuildTool (Join-Path $java 'jar.exe') @('uf', $unsigned, '-C', $build, 'classes.dex')
    Invoke-BuildTool (Join-Path $tools 'zipalign.exe') @('-f', '4', $unsigned, $aligned)

    $signer = Join-Path $tools 'lib\apksigner.jar'
    Invoke-BuildTool (Join-Path $java 'java.exe') @('-jar', $signer, 'sign', '--ks', $keyPath, '--ks-key-alias', $KeyAlias, '--ks-pass', 'env:APWMS_ANDROID_STOREPASS', '--v4-signing-enabled', 'false', '--out', $signed, $aligned)
    Invoke-BuildTool (Join-Path $java 'java.exe') @('-jar', $signer, 'verify', '--verbose', '--print-certs', $signed)
    Invoke-BuildTool (Join-Path $tools 'zipalign.exe') @('-c', '4', $signed)
    Copy-Item -LiteralPath $signed -Destination $output -Force
    Get-FileHash -LiteralPath $output -Algorithm SHA256
} finally {
    $actual = (Resolve-Path -LiteralPath $build -ErrorAction SilentlyContinue).ProviderPath
    if ($actual -and $actual.StartsWith($dist + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        Remove-Item -LiteralPath $actual -Recurse -Force
    }
}
