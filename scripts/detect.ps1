$ErrorActionPreference = 'SilentlyContinue'
Write-Host '=== COM ports ==='
[System.IO.Ports.SerialPort]::GetPortNames() | Sort-Object
Write-Host '=== USB / SDR / GPS devices (PNP) ==='
Get-PnpDevice -PresentOnly | Where-Object { $_.FriendlyName -match 'Hack|RTL|Pluto|Airspy|ADALM|SDR|GPS|u-blox|ublox|Si4i|NEO|LIP|COM|Serial|Bluetooth|FTDI|CH340|CP210' } | Select-Object FriendlyName, Class, Status, InstanceId | Format-Table -AutoSize -Wrap
Write-Host '=== USB devices (CIM) ==='
Get-CimInstance Win32_PnPEntity | Where-Object { $_.Name -match 'Hack|RTL|Pluto|Airspy|ADALM|SDR|GPS|u-blox|ublox|FTDI|CH340|CP210|COM' } | Select-Object Name, Status | Format-Table -AutoSize -Wrap
Write-Host '=== SDR CLI tools ==='
Get-Command hackrf_list,rtl_sdr,rtl_tcp,iio_pluto,airspyutil,SoX2,SoX,sdrpp,python,python3 -ErrorAction SilentlyContinue | Select-Object Name, Source | Format-Table -AutoSize
Write-Host '=== Listening UDP 7355 (gps-sdr-sim convention) ==='
Get-NetUDPEndpoint -ErrorAction SilentlyContinue | Where-Object LocalPort -eq 7355
Write-Host '=== All network adapters IPs ==='
Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -ne '127.0.0.1' } | Select-Object InterfaceAlias, IPAddress | Format-Table -AutoSize
