$ErrorActionPreference = 'Stop'
$clientDir = Split-Path -Parent $PSScriptRoot
$releaseDir = Join-Path (Split-Path -Parent $clientDir) 'downloads'
Push-Location $clientDir
try {
    $signing = Join-Path $clientDir 'android/key.properties'
    $keystore = Join-Path $clientDir 'android/app/kaogong-release.jks'
    if (-not (Test-Path -LiteralPath $signing)) {
        if (Test-Path -LiteralPath $keystore) { throw 'Restore the matching android/key.properties before rebuilding.' }
        $keytool = if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME 'bin/keytool.exe' } else { 'keytool.exe' }
        $bytes = New-Object byte[] 32
        $generator = [Security.Cryptography.RandomNumberGenerator]::Create()
        $generator.GetBytes($bytes)
        $generator.Dispose()
        $env:KAOGONG_SIGNING_PASS = [Convert]::ToBase64String($bytes)
        try {
            & $keytool -genkeypair -keystore $keystore -storetype PKCS12 -storepass:env KAOGONG_SIGNING_PASS -keypass:env KAOGONG_SIGNING_PASS -alias kaogong -keyalg RSA -keysize 3072 -validity 10000 -dname 'CN=Kaogong Android'
            if ($LASTEXITCODE -ne 0) { throw 'Android release signing key generation failed' }
            @('storeFile=kaogong-release.jks', 'keyAlias=kaogong', ('keyPassword=' + $env:KAOGONG_SIGNING_PASS), ('storePassword=' + $env:KAOGONG_SIGNING_PASS)) | Set-Content -LiteralPath $signing -Encoding Ascii
        } finally {
            Remove-Item Env:KAOGONG_SIGNING_PASS -ErrorAction SilentlyContinue
        }
        Write-Warning 'Back up android/key.properties and android/app/kaogong-release.jks for future upgrades.'
    }
    if (-not (Test-Path -LiteralPath $keystore)) { throw 'Restore android/app/kaogong-release.jks before rebuilding.' }
    flutter build apk --release --split-per-abi --target-platform android-arm64,android-arm
    if ($LASTEXITCODE -ne 0) { throw 'Android build failed' }
    New-Item -Path $releaseDir -ItemType Directory -Force | Out-Null
    foreach ($abi in @('arm64-v8a', 'armeabi-v7a')) {
        $destination = Join-Path $releaseDir "kaogong-$abi.apk"
        Copy-Item -LiteralPath "build/app/outputs/flutter-apk/app-$abi-release.apk" -Destination "$destination.tmp"
        Move-Item -LiteralPath "$destination.tmp" -Destination $destination -Force
    }
} finally {
    Pop-Location
}
