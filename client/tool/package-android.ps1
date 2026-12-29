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
    $release = Get-Content -LiteralPath 'build/app/outputs/apk/release/output-metadata.json' -Raw | ConvertFrom-Json
    New-Item -Path $releaseDir -ItemType Directory -Force | Out-Null
    foreach ($abi in @('arm64-v8a', 'armeabi-v7a')) {
        $destination = Join-Path $releaseDir "kaogong-$abi.apk"
        $apk = $release.elements | Where-Object { $_.outputFile -eq "app-$abi-release.apk" }
        if (-not $apk -or -not $apk.versionCode -or $apk.versionName -notmatch '^\d+\.\d+\.\d+$') {
            throw "Release metadata missing or invalid for $abi"
        }
        Copy-Item -LiteralPath (Join-Path 'build/app/outputs/flutter-apk' $apk.outputFile) -Destination "$destination.tmp"
        # Split APKs have different installed version codes even for the same Flutter build.
        $metadata = [ordered]@{
            platform = if ($abi.StartsWith('arm64')) { 'android-arm64' } else { 'android-arm' }
            version = $apk.versionName
            buildNumber = $apk.versionCode
            size = (Get-Item -LiteralPath "$destination.tmp").Length
            sha256 = (Get-FileHash -LiteralPath "$destination.tmp" -Algorithm SHA256).Hash.ToLowerInvariant()
        }
        $metadata | ConvertTo-Json -Compress | Set-Content -LiteralPath "$destination.json.tmp" -Encoding Ascii
        Move-Item -LiteralPath "$destination.tmp" -Destination $destination -Force
        Move-Item -LiteralPath "$destination.json.tmp" -Destination "$destination.json" -Force
    }
} finally {
    Pop-Location
}
