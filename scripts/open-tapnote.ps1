# Windows launch screen for the local workspace build.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$cli = Join-Path $PSScriptRoot '..\packages\tapnote\dist\cli.js'
if (!(Test-Path -LiteralPath $cli)) {
  throw 'Build the local tapnote workspace before using the launcher.'
}
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Open tapnote'
$form.ClientSize = '520,198'
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.Font = New-Object System.Drawing.Font('Segoe UI',10)
function Add-TapnoteField($kind,$text,$left,$top,$width) {
  $field = New-Object "System.Windows.Forms.$kind"
  $field.Text = $text
  $field.SetBounds($left,$top,$width,30)
  $form.Controls.Add($field)
  return $field
}
$null = Add-TapnoteField Label 'Project folder' 16 12 300
$folder = Add-TapnoteField TextBox '' 16 42 377
$browse = Add-TapnoteField Button 'Browse...' 400 40 102
$browse.Add_Click({
  $picker = New-Object System.Windows.Forms.FolderBrowserDialog
  $picker.Description = 'Select the project folder that contains your app'
  $picker.SelectedPath = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
  if ($picker.ShowDialog() -eq 'OK') { $folder.Text = $picker.SelectedPath }
  $picker.Dispose()
})
$null = Add-TapnoteField Label 'Port (optional)' 16 85 116
$port = Add-TapnoteField TextBox '' 132 83 80
$lan = Add-TapnoteField CheckBox 'Allow paired devices on trusted LAN' 225 82 290
$null = Add-TapnoteField Label 'Run only projects you trust. This executes local build scripts.' 16 115 495
$go = Add-TapnoteField Button 'Start or open' 166 151 162
$run = Add-TapnoteField Button 'Run project' 340 151 162
$run.DialogResult = 'Yes'
$go.DialogResult = 'OK'
$form.AcceptButton = $go
$choice = $form.ShowDialog()
if ($choice -notin @('OK','Yes')) { exit 0 }
$launch = @()
if ($choice -eq 'Yes') { $launch += '--run-project' }
$root = (Get-Item -LiteralPath $folder.Text).FullName
if (!(Test-Path -LiteralPath $root -PathType Container)) { throw 'Choose a project folder.' }
$flags = @()
if ($port.Text) {
  if ($port.Text -notmatch '^\d{1,5}$' -or [int]$port.Text -gt 65535) { throw 'Invalid port.' }
  $flags += @('--port',$port.Text)
}
if ($lan.Checked) { $flags += '--lan' }
if (!(Test-Path -LiteralPath (Join-Path $root '.tapnote\config.json'))) {
  & node $cli -C $root init
  if ($LASTEXITCODE) { exit 1 }
}
if (Test-Path -LiteralPath (Join-Path $root '.tapnote\runtime.json')) {
  & node $cli -C $root open @launch
  if (!$LASTEXITCODE) { exit 0 }
}
& node $cli -C $root start --open @flags @launch
exit $LASTEXITCODE
