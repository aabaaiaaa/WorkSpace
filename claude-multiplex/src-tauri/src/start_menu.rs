//! Plan 11 T39: Install a Start Menu .lnk shortcut with the AppUserModelID
//! baked in as a shell property, so OS toast notifications are attributed to
//! claude-multiplex on portable (non-installed) builds.
//!
//! Windows requires that the process's AppUserModelID also appear on a Start
//! Menu shortcut as `System.AppUserModel.ID`; without this the OS silently
//! drops toast notifications for apps that have no installer-registered entry.
//!
//! The shortcut is idempotent: if it already exists and points to the current
//! exe, it is not recreated.  The whole module is Windows-only.

#![cfg(target_os = "windows")]

use std::path::PathBuf;

/// Returns the path to the user-level Start Menu Programs folder:
/// `%APPDATA%\Microsoft\Windows\Start Menu\Programs`
fn start_menu_programs_dir() -> Option<PathBuf> {
    // dirs::data_dir() returns %APPDATA% on Windows.
    let appdata = dirs::data_dir()?;
    Some(appdata.join(r"Microsoft\Windows\Start Menu\Programs"))
}

/// Compute the full path of the shortcut file.
pub fn shortcut_path() -> Option<PathBuf> {
    Some(start_menu_programs_dir()?.join("claude-multiplex.lnk"))
}

/// Install (or refresh) the Start Menu shortcut for the current executable.
///
/// * `aumid` – the AppUserModelID string already registered via
///   `SetCurrentProcessExplicitAppUserModelID`, e.g. `"com.claudemultiplex.app"`.
///
/// Returns `Ok(true)` if the shortcut was created/updated, `Ok(false)` if it
/// was already up-to-date (no-op), or an `Err` string on failure.
pub fn install_or_refresh_shortcut(aumid: &str) -> Result<bool, String> {
    let exe = std::env::current_exe()
        .map_err(|e| format!("current_exe: {e}"))?;
    let exe_str = exe.to_string_lossy().into_owned();

    let lnk_path = shortcut_path()
        .ok_or_else(|| "could not resolve Start Menu Programs dir (%APPDATA%)".to_string())?;

    // Idempotency check: if shortcut exists and TargetPath matches, skip.
    if lnk_path.exists() {
        if let Ok(target) = read_lnk_target(&lnk_path) {
            if target.eq_ignore_ascii_case(&exe_str) {
                return Ok(false); // already up-to-date
            }
        }
    }

    let working_dir = exe.parent()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();

    let description = "claude-multiplex";

    create_shortcut_via_powershell(
        &lnk_path.to_string_lossy(),
        &exe_str,
        &working_dir,
        &exe_str, // icon = exe itself (embedded icon)
        description,
        aumid,
    )?;

    Ok(true)
}

/// Read the TargetPath of an existing .lnk file using PowerShell.
fn read_lnk_target(lnk_path: &PathBuf) -> Result<String, String> {
    let lnk_str = lnk_path.to_string_lossy().into_owned();
    let script = format!(
        r#"(New-Object -ComObject WScript.Shell).CreateShortcut('{lnk}').TargetPath"#,
        lnk = lnk_str.replace('\'', "''")
    );
    let output = powershell_run(&script)?;
    Ok(output.trim().to_string())
}

/// Create (or overwrite) the .lnk shortcut with the given properties and bake
/// in the `System.AppUserModel.ID` shell property using P/Invoke via
/// Add-Type in PowerShell.
fn create_shortcut_via_powershell(
    lnk_path: &str,
    target: &str,
    working_dir: &str,
    icon: &str,
    description: &str,
    aumid: &str,
) -> Result<(), String> {
    // Escape single-quotes for PowerShell string literals.
    let esc = |s: &str| s.replace('\'', "''");

    // This PowerShell script:
    //  1. Creates the .lnk via WScript.Shell COM automation.
    //  2. Reopens it via IShellLink + IPropertyStore through P/Invoke to set
    //     the System.AppUserModel.ID shell property (pid 5 on the known GUID).
    //     This is the critical step that makes Windows toast notifications work.
    let script = format!(
        r#"
$lnk = '{lnk}'
$target = '{target}'
$workDir = '{workdir}'
$icon = '{icon}'
$desc = '{desc}'
$aumid = '{aumid}'

# Step 1 — create .lnk via WScript.Shell
$ws = New-Object -ComObject WScript.Shell
$sc = $ws.CreateShortcut($lnk)
$sc.TargetPath = $target
$sc.WorkingDirectory = $workDir
$sc.IconLocation = "$icon,0"
$sc.Description = $desc
$sc.Save()

# Step 2 — set System.AppUserModel.ID via IPropertyStore P/Invoke
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

namespace StartMenu {{
    [StructLayout(LayoutKind.Sequential)]
    public struct PROPERTYKEY {{
        public Guid fmtid;
        public uint pid;
    }}

    [StructLayout(LayoutKind.Explicit)]
    public struct PROPVARIANT {{
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(8)] public IntPtr pwszVal;
        public static PROPVARIANT FromString(string s) {{
            var pv = new PROPVARIANT();
            PropVariantInit(ref pv);
            InitPropVariantFromString(s, out pv);
            return pv;
        }}
    }}

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IPropertyStore {{
        int GetCount(out uint count);
        int GetAt(uint iProp, out PROPERTYKEY key);
        int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
        int SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
        int Commit();
    }}

    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IShellLinkW {{
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszFile, int cch, IntPtr pfd, uint fFlags);
        void GetIDList(out IntPtr ppidl);
        void SetIDList(IntPtr pidl);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszName, int cch);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszDir, int cch);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszArgs, int cch);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);
        void GetHotkey(out ushort pwHotkey);
        void SetHotkey(ushort wHotkey);
        void GetShowCmd(out int piShowCmd);
        void SetShowCmd(int iShowCmd);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszIconPath, int cch, out int piIcon);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, uint dwReserved);
        void Resolve(IntPtr hwnd, uint fFlags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);
    }}

    [ComImport, Guid("0000010B-0000-0000-C000-000000000046"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IPersistFile {{
        void GetClassID(out Guid pClassID);
        int IsDirty();
        void Load([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, uint dwMode);
        void Save([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, [MarshalAs(UnmanagedType.Bool)] bool fRemember);
        void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string pszFileName);
        void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string ppszFileName);
    }}

    public static class ShellHelper {{
        static readonly Guid CLSID_ShellLink = new Guid("00021401-0000-0000-C000-000000000046");
        static readonly Guid IID_IShellLinkW  = new Guid("000214F9-0000-0000-C000-000000000046");

        // System.AppUserModel.ID = {{9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}}, pid 5
        static readonly PROPERTYKEY PKEY_AppUserModel_ID = new PROPERTYKEY {{
            fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"),
            pid   = 5
        }};

        [DllImport("ole32.dll")] static extern int CoInitializeEx(IntPtr reserved, uint dwCoInit);
        [DllImport("ole32.dll")] static extern void CoUninitialize();
        [DllImport("ole32.dll")] static extern int CoCreateInstance(
            ref Guid rclsid, IntPtr pUnkOuter, uint dwClsContext,
            ref Guid riid, out IntPtr ppv);

        [DllImport("ole32.dll")] public extern static int PropVariantInit(ref PROPVARIANT pv);
        [DllImport("propsys.dll")] public extern static int InitPropVariantFromString(
            [MarshalAs(UnmanagedType.LPWStr)] string psz, out PROPVARIANT ppropvar);
        [DllImport("ole32.dll")] public extern static int PropVariantClear(ref PROPVARIANT pv);

        public static void SetAumid(string lnkPath, string aumid) {{
            CoInitializeEx(IntPtr.Zero, 0); // COINIT_APARTMENTTHREADED
            try {{
                var clsid = CLSID_ShellLink;
                var iid   = IID_IShellLinkW;
                IntPtr pv;
                int hr = CoCreateInstance(ref clsid, IntPtr.Zero, 1 /*CLSCTX_INPROC_SERVER*/,
                                          ref iid, out pv);
                if (hr != 0) throw new Exception("CoCreateInstance failed: " + hr.ToString("X8"));

                var link = (IShellLinkW)Marshal.GetObjectForIUnknown(pv);
                var persist = (IPersistFile)link;
                persist.Load(lnkPath, 0);

                var store = (IPropertyStore)link;
                var propVar = PROPVARIANT.FromString(aumid);
                var key = PKEY_AppUserModel_ID;
                store.SetValue(ref key, ref propVar);
                store.Commit();
                PropVariantClear(ref propVar);

                persist.Save(lnkPath, true);
                Marshal.ReleaseComObject(link);
            }} finally {{
                CoUninitialize();
            }}
        }}
    }}
}}
'@

[StartMenu.ShellHelper]::SetAumid($lnk, $aumid)
Write-Output 'OK'
"#,
        lnk = esc(lnk_path),
        target = esc(target),
        workdir = esc(working_dir),
        icon = esc(icon),
        desc = esc(description),
        aumid = esc(aumid),
    );

    let out = powershell_run(&script)?;
    if out.trim().ends_with("OK") {
        Ok(())
    } else {
        Err(format!("PowerShell shortcut script unexpected output: {out}"))
    }
}

/// Run a PowerShell one-liner / here-doc via `powershell.exe -Command`.
/// Uses the well-known absolute path so it works even if PATH is minimal.
fn powershell_run(script: &str) -> Result<String, String> {
    use std::process::Command;

    // powershell.exe ships on every Windows install at this location.
    let ps = r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe";

    let output = Command::new(ps)
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            script,
        ])
        .output()
        .map_err(|e| format!("powershell.exe launch failed: {e}"))?;

    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
        let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
        Err(format!(
            "powershell.exe exited {:?}\nstdout: {stdout}\nstderr: {stderr}",
            output.status.code()
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shortcut_path_ends_with_lnk() {
        if let Some(p) = shortcut_path() {
            assert!(
                p.to_string_lossy().ends_with("claude-multiplex.lnk"),
                "expected .lnk suffix, got: {}",
                p.display()
            );
        }
        // If %APPDATA% is not set (unusual CI), skip rather than panic.
    }

    #[test]
    fn start_menu_programs_dir_contains_programs() {
        if let Some(p) = start_menu_programs_dir() {
            assert!(
                p.to_string_lossy().contains("Programs"),
                "expected Programs in path, got: {}",
                p.display()
            );
        }
    }
}
