# Exercise the actual installer UI. Never pass /D or click through the directory page.
param(
    [Parameter(Mandatory)][string]$Setup,
    [Parameter(Mandatory)][string]$ExpectedDirectory
)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class SetupUi {
    delegate bool EnumFn(IntPtr hwnd, IntPtr unused);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumFn callback, IntPtr unused);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr hwnd, EnumFn callback, IntPtr unused);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int length);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr hwnd, int msg, IntPtr len, StringBuilder text, int flags, int ms, out IntPtr result);
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr hwnd, int id);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd,int msg,IntPtr w, IntPtr l);
    public static string Text(IntPtr hwnd) {
        var buf=new StringBuilder(2048); IntPtr read;
        SendMessageTimeout(hwnd,13,(IntPtr)2048,buf,2,1000,out read);
        return buf.ToString();
    }
    public static IntPtr Window(int pid) {
        IntPtr result=IntPtr.Zero;
        EnumWindows((w,unused)=>{
            uint owner; GetWindowThreadProcessId(w,out owner);
            if (owner==pid && GetDlgItem(w,1)!=IntPtr.Zero && GetDlgItem(w,2)!=IntPtr.Zero) result=w;
            return true;
        },IntPtr.Zero);
        return result;
    }
    public static IntPtr Folder(IntPtr hwnd) {
        IntPtr result=IntPtr.Zero;
        EnumChildWindows(hwnd,(w,unused)=>{
            var cls=new StringBuilder(64);GetClassName(w,cls,64);
            if (cls.ToString()=="Edit") result=w;
            return true;
        },IntPtr.Zero);
        return result;
    }
}
'@
$file = (Resolve-Path -LiteralPath $Setup).Path
$proc = Start-Process -FilePath $file -PassThru -WindowStyle Hidden
try {
    $advanced = $false
    $until = [DateTime]::UtcNow.AddSeconds(90)
    do {
        Start-Sleep -Milliseconds 300
        if ($proc.HasExited) { throw "Setup exited early: $($proc.ExitCode)" }
        $dialog = [SetupUi]::Window($proc.Id)
        if ($dialog -eq [IntPtr]::Zero) {continue}
        $next = [SetupUi]::GetDlgItem($dialog,1)
        $edit = [SetupUi]::Folder($dialog)
        if ($edit -ne [IntPtr]::Zero) {
            Start-Sleep -Milliseconds 400
            $value = [SetupUi]::Text($edit)
            if (!$value) {throw "Empty installation directory"}
            if ($value -ne $ExpectedDirectory) {throw "Wrong directory: $value"}
            if (![SetupUi]::IsWindowEnabled($next)) {throw "Next is disabled"}
            Write-Host 'PASS: startup without /D; exact expected directory; Next enabled.'
            return
        }
        if (!$advanced -and [SetupUi]::IsWindowEnabled($next) -and [SetupUi]::Text($next) -match 'Next') {
            $advanced = [SetupUi]::PostMessage($next,245,0,0)
        }
    } while ([DateTime]::UtcNow -lt $until)
    throw 'Directory page did not appear.'
} finally {
    if (!$proc.HasExited) { $proc.Kill(); $proc.WaitForExit() }
    $proc.Dispose()
}
