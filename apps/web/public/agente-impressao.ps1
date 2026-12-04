#requires -Version 5.1
[CmdletBinding()]
param(
    [ValidateSet('Configurar', 'Executar')]
    [string]$Acao = 'Executar',
    [ValidatePattern('^[A-Za-z0-9_-]{1,48}$')]
    [string]$Nome = 'Zebra',
    [string]$Servidor,
    [ValidateSet('rede', 'windows')]
    [string]$Modo,
    [string]$Destino,
    [switch]$AoEntrar,
    [switch]$UmaVez
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Test-PrinterAddress([string]$Address) {
    $ip = $null
    if ($Address -notmatch '^\d{1,3}(\.\d{1,3}){3}$' -or
        -not [Net.IPAddress]::TryParse($Address, [ref]$ip) -or $ip.ToString() -ne $Address) { return $false }
    $octets = $ip.GetAddressBytes()
    return ($octets[0] -eq 10 -or $octets[0] -eq 127 -or
        ($octets[0] -eq 172 -and $octets[1] -ge 16 -and $octets[1] -le 31) -or
        ($octets[0] -eq 192 -and $octets[1] -eq 168))
}

function Assert-PrinterConfiguration([string]$ServerUrl, [string]$Type, [string]$Target) {
    $uri = $null
    if (-not [Uri]::TryCreate($ServerUrl, [UriKind]::Absolute, [ref]$uri) -or $uri.Scheme -ne 'https' -or
        $uri.UserInfo -or $uri.Query -or $uri.Fragment -or $uri.AbsolutePath -ne '/') {
        throw 'Informe o endereco HTTPS do WMS, sem caminho, usuario ou senha.'
    }
    if ($Type -eq 'rede' -and (Test-PrinterAddress $Target)) { return }
    if ($Type -eq 'windows' -and $Target.Length -ge 1 -and $Target.Length -le 180 -and
        $Target -notmatch '[\x00-\x1f\\/]') { return }
    throw 'Informe um IPv4 privado para rede ou o nome de uma fila local do Windows.'
}

function Initialize-RawSpooler {
    if ('ApWmsRawPrinter' -as [Type]) { return }
    Add-Type -Language CSharp @'
using System;
using System.Runtime.InteropServices;

public static class ApWmsRawPrinter {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct DocInfo {
        [MarshalAs(UnmanagedType.LPWStr)] public string Name;
        [MarshalAs(UnmanagedType.LPWStr)] public string Output;
        [MarshalAs(UnmanagedType.LPWStr)] public string Type;
    }

    [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
    private static extern bool OpenPrinter(string name, out IntPtr printer, IntPtr defaults);
    [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
    private static extern uint StartDocPrinter(IntPtr printer, uint level, ref DocInfo info);
    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool StartPagePrinter(IntPtr printer);
    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool WritePrinter(IntPtr printer, byte[] data, uint count, out uint written);
    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool EndPagePrinter(IntPtr printer);
    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool EndDocPrinter(IntPtr printer);
    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool AbortPrinter(IntPtr printer);
    [DllImport("winspool.drv", SetLastError = true)]
    private static extern bool ClosePrinter(IntPtr printer);

    public static string Send(string queue, byte[] bytes) {
        IntPtr printer;
        if (!OpenPrinter(queue, out printer, IntPtr.Zero)) return "falhou";
        try {
            var doc = new DocInfo { Name = "APWms - Etiquetas Full", Output = null, Type = "RAW" };
            if (StartDocPrinter(printer, 1, ref doc) == 0) return "falhou";
            if (!StartPagePrinter(printer)) {
                AbortPrinter(printer);
                return "falhou";
            }
            uint written;
            if (!WritePrinter(printer, bytes, (uint) bytes.Length, out written) || written != bytes.Length
                || !EndPagePrinter(printer) || !EndDocPrinter(printer)) {
                AbortPrinter(printer);
                return "indeterminado";
            }
            return "enviado";
        } finally {
            ClosePrinter(printer);
        }
    }
}
'@
}

function Send-NetworkLabel([string]$Address, [byte[]]$Bytes) {
    if (-not (Test-PrinterAddress $Address)) { return 'falhou' }
    $client = [Net.Sockets.TcpClient]::new()
    try {
        try {
            $attempt = $client.ConnectAsync($Address, 9100)
            if (-not $attempt.Wait(5000) -or -not $client.Connected) { return 'falhou' }
        } catch {
            return 'falhou'
        }
        $stream = $client.GetStream()
        $stream.WriteTimeout = 10000
        $stream.Write($Bytes, 0, $Bytes.Length)
        $stream.Flush()
        return 'enviado'
    } catch {
        return 'indeterminado'
    } finally {
        $client.Dispose()
    }
}

function Invoke-WmsPrintApi($Client, [string]$Path, [hashtable]$Payload) {
    $content = $null
    $response = $null
    try {
        if ($Payload) {
            $content = [Net.Http.StringContent]::new(($Payload | ConvertTo-Json -Compress), [Text.Encoding]::UTF8, 'application/json')
        }
        $response = $Client.PostAsync($Path, $content).GetAwaiter().GetResult()
        $http = [int]$response.StatusCode
        if ($http -eq 200) {
            return @{ Http = 200; Data = ($response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json) }
        }
        return @{ Http = $http; Data = $null }
    } finally {
        if ($response) { $response.Dispose() }
        if ($content) { $content.Dispose() }
    }
}

if ($MyInvocation.InvocationName -eq '.') { return }

$folder = Join-Path $env:LOCALAPPDATA 'APWms\Impressao'
$configPath = Join-Path $folder ($Nome + '.json')

if ($Acao -eq 'Configurar') {
    Assert-PrinterConfiguration $Servidor $Modo $Destino
    $secret = Read-Host 'Cole a chave da impressora exibida no WMS' -AsSecureString
    if ($secret.Length -ne 43) { throw 'Chave invalida. Copie a chave inteira exibida no WMS.' }
    [IO.Directory]::CreateDirectory($folder) | Out-Null
    @{ servidor = $Servidor; modo = $Modo; destino = $Destino; segredo = (ConvertFrom-SecureString $secret) } |
        ConvertTo-Json | Set-Content -LiteralPath $configPath -Encoding UTF8
    $secret.Dispose()
    if ($AoEntrar) {
        $installed = Join-Path $folder 'agente-impressao.ps1'
        if ($PSCommandPath -ne $installed) { Copy-Item -LiteralPath $PSCommandPath -Destination $installed -Force }
        $current = [Security.Principal.WindowsIdentity]::GetCurrent().Name
        $windowsPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $action = New-ScheduledTaskAction -Execute $windowsPowerShell -Argument ('-NoProfile -WindowStyle Hidden -File "{0}" -Acao Executar -Nome {1}' -f $installed, $Nome)
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $current
        $principal = New-ScheduledTaskPrincipal -UserId $current -LogonType Interactive -RunLevel Limited
        $options = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
        Register-ScheduledTask -TaskName ('APWms Impressao ' + $Nome) -Action $action -Trigger $trigger -Principal $principal -Settings $options -Force | Out-Null
        Start-ScheduledTask -TaskName ('APWms Impressao ' + $Nome)
    }
    Write-Output ('Configuracao salva para ' + $Nome + '.')
    return
}

if (-not (Test-Path -LiteralPath $configPath)) { throw 'Configure a impressora antes de executar o agente.' }
$config = Get-Content -Raw -LiteralPath $configPath | ConvertFrom-Json
Assert-PrinterConfiguration $config.servidor $config.modo $config.destino

if ($config.modo -eq 'windows') { Initialize-RawSpooler }
Add-Type -AssemblyName System.Net.Http
$handler = [Net.Http.HttpClientHandler]::new()
$handler.AllowAutoRedirect = $false
$client = [Net.Http.HttpClient]::new($handler)
$client.BaseAddress = [Uri]$config.servidor
$client.Timeout = [TimeSpan]::FromSeconds(15)
$secret = ConvertTo-SecureString $config.segredo
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
try {
    $rawToken = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    $client.DefaultRequestHeaders.Authorization = [Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer', $rawToken)
    $rawToken = $null
} finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    $secret.Dispose()
}

try {
    Write-Output ('Agente escutando trabalhos para ' + $Nome + '.')
    do {
        $job = $null
        try {
            $incoming = Invoke-WmsPrintApi $client 'api/agente-impressao/buscar'
            if ($incoming.Http -eq 401) {
                Write-Warning 'A chave da impressora foi substituida ou a impressora foi desativada.'
                break
            }
            if ($incoming.Http -eq 200) { $job = $incoming.Data }
        } catch {
            Write-Warning 'Nao foi possivel buscar trabalhos no WMS. O agente vai tentar novamente.'
        }
        if ($job) {
            $status = 'falhou'
            try {
                if ($job.modo -ceq $config.modo -and $job.destino -ceq $config.destino) {
                    $data = [Text.Encoding]::UTF8.GetBytes([string]$job.zpl)
                    if ($config.modo -eq 'rede') { $status = Send-NetworkLabel $config.destino $data }
                    else { $status = [ApWmsRawPrinter]::Send($config.destino, $data) }
                }
            } catch {
                $status = 'indeterminado'
            }
            $body = @{ recebimentoId = $job.recebimentoId; status = $status }
            $reported = $false
            for ($attempt = 0; $attempt -lt 3; $attempt++) {
                try {
                    $reported = (Invoke-WmsPrintApi $client ('api/agente-impressao/' + $job.id + '/resultado') $body).Http -eq 200
                    if ($reported) { break }
                } catch {
                    Write-Warning 'O WMS ainda nao recebeu o resultado do envio.'
                }
                Start-Sleep -Seconds (1 + $attempt * 2)
            }
            if (-not $reported) { Write-Warning 'O envio ficou sem confirmacao no WMS. O agente nao repetira a impressao.' }
        }
        if (-not $UmaVez) { Start-Sleep -Seconds 5 }
    } while (-not $UmaVez)
} finally {
    $client.Dispose()
}
