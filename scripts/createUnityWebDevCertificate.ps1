param([switch] $RefreshFiles)

$ErrorActionPreference = 'Stop'
$frontendRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$directory = Join-Path $frontendRoot '.tmp\unity-web-dev'
New-Item -ItemType Directory -Path $directory -Force | Out-Null
# 保存当前已能导出证书的运行库位置，让资源管理器双击启动时也能找到同一个运行库。
# 此文件属于本机启动配置，与证书一起保留；路径变更后再次初始化即可更新。
[System.IO.File]::WriteAllText((Join-Path $directory 'powershell-path.txt'),
    (Join-Path $PSHOME 'pwsh.exe'), [System.Text.UTF8Encoding]::new($false))
$marker = Join-Path $directory 'cert-thumbprint.txt'
$keyFile = Join-Path $directory 'localhost-key.pem'
$certFile = Join-Path $directory 'localhost-cert.pem'
$thumbprint = if (Test-Path -LiteralPath $marker) { (Get-Content -LiteralPath $marker -Raw).Trim() } else { '' }
$installed = if ($thumbprint) { Get-Item -LiteralPath "Cert:\CurrentUser\My\$thumbprint" -ErrorAction SilentlyContinue } else { $null }
$trusted = if ($thumbprint) { Test-Path -LiteralPath "Cert:\CurrentUser\Root\$thumbprint" } else { $false }
if ($installed -and $installed.HasPrivateKey -and $trusted -and $installed.NotAfter -gt (Get-Date).AddDays(1)) {
    # 导出文件丢失或不匹配时仍复用证书库中已信任的证书，避免重建用户的浏览器信任。
    if (-not $RefreshFiles -and (Test-Path -LiteralPath $keyFile) -and (Test-Path -LiteralPath $certFile)) {
        Write-Output "已复用本机 localhost 证书：$thumbprint"
        exit 0
    }
    $certificate = $installed
} else {
    $certificate = New-SelfSignedCertificate -DnsName 'localhost' -CertStoreLocation 'Cert:\CurrentUser\My' `
        -NotAfter (Get-Date).AddDays(30) -KeyExportPolicy Exportable -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256
    $cerFile = Join-Path $directory 'localhost.cer'
    Export-Certificate -Cert $certificate -FilePath $cerFile | Out-Null
    Import-Certificate -FilePath $cerFile -CertStoreLocation 'Cert:\CurrentUser\Root' | Out-Null
    [System.IO.File]::WriteAllText($marker, $certificate.Thumbprint, [System.Text.UTF8Encoding]::new($false))
}

# 证书的公钥和私钥来自同一个证书对象。导出结束立即释放私钥句柄。
$privateKey = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($certificate)
try { [System.IO.File]::WriteAllText($keyFile, $privateKey.ExportPkcs8PrivateKeyPem()) }
finally { $privateKey.Dispose() }
[System.IO.File]::WriteAllText($certFile, $certificate.ExportCertificatePem())
Write-Output "已准备本机 localhost 证书：$($certificate.Thumbprint)"
