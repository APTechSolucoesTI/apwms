# Coletor Android do WMS Nadel

O aplicativo abre o coletor do WMS em `https://apwms.aptechinfo.app.br/coletor`. Use o mesmo login do WMS e escolha uma empresa autorizada. A sessão é mantida pelo cookie HTTPS emitido pelo WMS, no armazenamento privado do aplicativo. O APK requer Android 6 ou superior e o Android System WebView atualizado.

## Instalação e teste no coletor

1. Copie o APK assinado para o coletor e abra-o. Se o Android solicitar, permita a instalação pelo aplicativo de arquivos utilizado para abrir o APK. Outra opção é `adb install -r APWms-Coletor.apk` com depuração USB autorizada.
2. Abra **WMS Nadel Coletor**, entre no WMS e selecione a empresa. Use **Remessas Full** para separar e conferir ou **Estoque** para receber, armazenar, movimentar e contar.
3. No equipamento, configure o leitor integrado como **Keyboard Wedge**, **Teclado** ou **HID**, conforme o fabricante. Selecione **Enter** como sufixo. O modo teclado envia as leituras ao campo em foco. O WMS valida código e etapa. Esse modo identifica a entrada como teclas e não informa se vieram do leitor ou de outro teclado físico.
4. Faça leituras de localização e produto, incluindo um código incorreto. Confira o som, o resultado visual e as quantidades. Para testar retomada, desconecte a rede após uma leitura, reconecte e reabra a operação. Confira o progresso no WMS antes de repetir uma leitura cujo resultado ficou incerto.

## Compilação no Windows

Use JDK 21 e Android SDK com `platforms;android-35` e `build-tools;35.0.0`. Configure `JAVA_HOME`, `ANDROID_HOME`, `APWMS_ANDROID_KEYSTORE` e `APWMS_ANDROID_STOREPASS` no ambiente do processo. O keystore deve conter o alias `apwms-coletor`, ou informe `-KeyAlias` ao script. Guarde o keystore e a senha fora do Git. Use a mesma chave nas atualizações para manter a instalação existente.

```powershell
pwsh -File apps/collector-android/build.ps1
```

O script testa a navegação permitida, empacota o aplicativo e verifica a assinatura e o alinhamento. O arquivo padrão é `apps/collector-android/dist/APWms-Coletor.apk`.
