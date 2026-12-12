Add-Type -AssemblyName System.Drawing
$slides=@(
@('Pinterest demo','Record the live connection and a test Pin.','Start with Peers Global Social open in Settings.','01   /   PREPARATION'),
@('Connect Pinterest','Open Connected Social Accounts.','Choose Connect Pinterest and keep the redirect in view.','02   /   SETTINGS'),
@('Show consent','Keep the Pinterest permission screen visible.','Review the requested access, then approve on Pinterest.','03   /   OAUTH'),
@('Verify the board','Show the board returned by Pinterest in Settings.','If you see HTTP 403, stop and resolve access before recording again.','04   /   CONNECTION'),
@('Create a test Pin','Choose your board and add one JPEG or PNG.','Write a short description and preview the image.','05   /   COMPOSER'),
@('Show the result','Publish the test Pin and show the returned result.','Open the Pin in the creator account to confirm it appeared.','06   /   TRIAL ACCESS'),
@('Review your take','Check that consent and the live result are visible.','Keep passwords, callback codes and API secrets out of the video.','07   /   FINAL CHECK'))
function Label($s,$size,$x,$y,$color,$style='Regular'){
$f=[Drawing.Font]::new('Segoe UI',$size,$style,[Drawing.GraphicsUnit]::Pixel)
$b=[Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml($color))
$g.DrawString($s,$f,$b,$x,$y)
$f.Dispose();$b.Dispose()
}
for($i=0;$i -lt 7;$i++){
$m=[Drawing.Bitmap]::new(1280,720)
$g=[Drawing.Graphics]::FromImage($m)
$g.Clear([Drawing.ColorTranslator]::FromHtml('#101930'))
$g.TextRenderingHint='AntiAliasGridFit'
$g.SmoothingMode='AntiAlias'
$g.FillEllipse([Drawing.Brushes]::Coral,76,67,22,22)
Label 'PEERS GLOBAL SOCIAL' 21 110 62 '#FFFFFF' Bold
Label 'RECORDING GUIDE' 20 1000 62 '#B2C4DF' Bold
Label $slides[$i][3] 23 74 212 '#FF997E' Bold
Label $slides[$i][0] 78 69 257 '#FFFFFF' Bold
Label $slides[$i][1] 35 73 390 '#FFFFFF'
Label $slides[$i][2] 30 74 460 '#BDCEE9'
for($j=0;$j -lt 7;$j++){ $brush=if($j -le $i){[Drawing.Brushes]::Coral}else{[Drawing.Brushes]::DarkSlateGray};$g.FillRectangle($brush,(78+$j*162),631,149,6)}
$m.Save("$PWD\.demo-tools\frame$i.png",[Drawing.Imaging.ImageFormat]::Png)
$g.Dispose();$m.Dispose()
}
