' Runs a command with no window at all (used by update.bat and start.bat to open the Score Overlays window
' without leaving a black terminal behind). Arguments: <folder> <command> [args...]
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = WScript.Arguments(0)
cmd = ""
For i = 1 To WScript.Arguments.Count - 1
  a = WScript.Arguments(i)
  If InStr(a, " ") > 0 Then a = """" & a & """"
  cmd = cmd & a & " "
Next
sh.Run Trim(cmd), 0, False
