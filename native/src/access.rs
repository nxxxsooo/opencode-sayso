//! Whether the system lets this process use the microphone, and on whose behalf.
//!
//! macOS grants the microphone to the app responsible for a process, not to the process: the
//! terminal the plugin runs in, or the OpenCode desktop app. Asking here never shows a prompt
//! and never opens the microphone; opening the device does both.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
// Only macOS answers; elsewhere it is always `Unknown`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub enum Access {
    Allowed,
    /// Not asked yet: opening the microphone makes the system ask.
    Undetermined,
    Denied,
    /// Denied by a policy the user cannot change.
    Restricted,
    /// This system does not say.
    Unknown,
}

impl Access {
    pub fn name(self) -> &'static str {
        match self {
            Access::Allowed => "allowed",
            Access::Undetermined => "undetermined",
            Access::Denied => "denied",
            Access::Restricted => "restricted",
            Access::Unknown => "unknown",
        }
    }

    pub fn refused(self) -> bool {
        matches!(self, Access::Denied | Access::Restricted)
    }
}

/// What to do about a microphone that was opened while access was still `before`.
#[derive(Debug, PartialEq, Eq)]
pub enum Step {
    /// Nothing was pending, or the system does not say.
    Carry,
    /// The user has not answered yet.
    Wait,
    /// Allowed just now. A device opened before that keeps delivering silence, so open it again.
    Reopen,
    Refuse,
}

pub fn step(before: Access, now: Access) -> Step {
    match (before, now) {
        (_, Access::Denied | Access::Restricted) => Step::Refuse,
        (Access::Undetermined, Access::Undetermined) => Step::Wait,
        (Access::Undetermined, Access::Allowed) => Step::Reopen,
        _ => Step::Carry,
    }
}

pub fn describe() -> serde_json::Value {
    let responsible = imp::responsible();
    serde_json::json!({
        "type": "access",
        "microphone": imp::microphone().name(),
        "app": responsible.as_ref().map(|(_, path)| app_name(path)),
        "responsible": responsible.map(|(pid, path)| serde_json::json!({ "pid": pid, "path": path })),
    })
}

pub fn microphone() -> Access {
    imp::microphone()
}

/// The name the user knows the responsible app by: its bundle, else its program.
pub fn app() -> Option<String> {
    imp::responsible().map(|(_, path)| app_name(&path))
}

fn app_name(path: &str) -> String {
    let parts: Vec<&str> = path.split('/').collect();
    parts
        .iter()
        .find_map(|part| part.strip_suffix(".app"))
        .or(parts.last().copied())
        .unwrap_or(path)
        .to_string()
}

#[cfg(target_os = "macos")]
mod imp {
    use std::ffi::CStr;
    use std::ffi::c_char;
    use std::ffi::c_int;
    use std::ffi::c_void;

    use super::Access;

    #[link(name = "AVFoundation", kind = "framework")]
    unsafe extern "C" {
        static AVMediaTypeAudio: *const c_void;
    }

    #[link(name = "objc")]
    unsafe extern "C" {
        fn objc_getClass(name: *const c_char) -> *const c_void;
        fn sel_registerName(name: *const c_char) -> *const c_void;
        fn objc_msgSend();
    }

    unsafe extern "C" {
        fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
        fn proc_pidpath(pid: c_int, buffer: *mut c_void, size: u32) -> c_int;
    }

    const RTLD_DEFAULT: *mut c_void = -2isize as *mut c_void;

    pub fn microphone() -> Access {
        // SAFETY: `+[AVCaptureDevice authorizationStatusForMediaType:]` takes an NSString and
        // returns an NSInteger; the class and the constant come from the linked framework.
        let status = unsafe {
            let class = objc_getClass(c"AVCaptureDevice".as_ptr());
            if class.is_null() {
                return Access::Unknown;
            }
            let selector = sel_registerName(c"authorizationStatusForMediaType:".as_ptr());
            let send: unsafe extern "C" fn(*const c_void, *const c_void, *const c_void) -> isize =
                std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            send(class, selector, AVMediaTypeAudio)
        };
        match status {
            0 => Access::Undetermined,
            1 => Access::Restricted,
            2 => Access::Denied,
            3 => Access::Allowed,
            _ => Access::Unknown,
        }
    }

    /// The process the system holds responsible for this one, and its program.
    pub fn responsible() -> Option<(i32, String)> {
        // SAFETY: the symbol is looked up at run time because it is not public API; it takes a
        // pid and returns one. `proc_pidpath` writes at most `size` bytes, NUL-terminated.
        unsafe {
            let symbol = dlsym(
                RTLD_DEFAULT,
                c"responsibility_get_pid_responsible_for_pid".as_ptr(),
            );
            if symbol.is_null() {
                return None;
            }
            let lookup: unsafe extern "C" fn(c_int) -> c_int = std::mem::transmute(symbol);
            let pid = lookup(std::process::id() as c_int);
            if pid <= 0 {
                return None;
            }
            let mut buffer = [0u8; 4096];
            let length = proc_pidpath(pid, buffer.as_mut_ptr().cast(), buffer.len() as u32);
            if length <= 0 {
                return None;
            }
            let path = CStr::from_bytes_until_nul(&buffer).ok()?;
            Some((pid, path.to_string_lossy().into_owned()))
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    use super::Access;

    pub fn microphone() -> Access {
        Access::Unknown
    }

    pub fn responsible() -> Option<(i32, String)> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_microphone_opened_before_the_answer_is_opened_again_once_allowed() {
        assert_eq!(step(Access::Undetermined, Access::Undetermined), Step::Wait);
        assert_eq!(step(Access::Undetermined, Access::Allowed), Step::Reopen);
        assert_eq!(step(Access::Undetermined, Access::Denied), Step::Refuse);
        assert_eq!(step(Access::Allowed, Access::Allowed), Step::Carry);
        assert_eq!(step(Access::Allowed, Access::Denied), Step::Refuse);
        assert_eq!(step(Access::Unknown, Access::Unknown), Step::Carry);
    }

    #[test]
    fn the_app_is_named_the_way_system_settings_names_it() {
        assert_eq!(
            app_name("/Applications/OpenCode.app/Contents/MacOS/OpenCode"),
            "OpenCode"
        );
        assert_eq!(
            app_name("/Applications/Ghostty.app/Contents/MacOS/ghostty"),
            "Ghostty"
        );
        assert_eq!(app_name("/usr/local/bin/opencode"), "opencode");
    }
}
