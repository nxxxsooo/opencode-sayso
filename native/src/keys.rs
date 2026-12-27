//! Which keys are down, to tell when a held shortcut is let go: the app says only that it was
//! pressed. Modifiers are left out, so that letting go of one of them first changes nothing.
//! Asked only while a key is held; which key it is goes nowhere.

/// macOS answers this without an Accessibility or Input Monitoring permission.
#[cfg(target_os = "macos")]
pub fn down() -> Vec<u16> {
    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn CGEventSourceKeyState(state: i32, key: u16) -> bool;
    }
    const COMBINED_SESSION: i32 = 0;
    // Command, shift, caps lock, option, control and fn, left and right.
    (0..128)
        .filter(|key| !(54..=63).contains(key))
        // SAFETY: takes two numbers and reads the event system's state.
        .filter(|key| unsafe { CGEventSourceKeyState(COMBINED_SESSION, *key) })
        .collect()
}

#[cfg(target_os = "windows")]
pub fn down() -> Vec<u16> {
    use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    // From backspace on, which leaves out the mouse's buttons; then shift, control, alt, caps
    // lock and the Windows keys.
    (0x08..0xFF)
        .filter(|key| !matches!(key, 0x10..=0x12 | 0x14 | 0x5B | 0x5C | 0xA0..=0xA5))
        // SAFETY: takes a number and reads the keyboard's state.
        .filter(|key| unsafe { GetAsyncKeyState(i32::from(*key)) } < 0)
        .collect()
}

/// Elsewhere there is nothing to ask: every press is a tap.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn down() -> Vec<u16> {
    Vec::new()
}
