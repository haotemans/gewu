//! One desktop host per Windows session, shared by both launchers.
use std::{
    io,
    os::windows::io::{FromRawHandle, OwnedHandle},
    ptr::{null, null_mut},
    thread,
    time::{Duration, Instant},
};
use windows_sys::{
    Win32::{
        Foundation::{ERROR_ALREADY_EXISTS, GetLastError, HWND},
        System::Threading::CreateMutexW,
        UI::WindowsAndMessaging::{
            FindWindowExW, GetPropW, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
            SW_RESTORE, SetForegroundWindow, ShowWindowAsync,
        },
    },
    core::w,
};

/// Keep the handle through shutdown. A second launch may arrive before the
/// first has opened its window, or just as the old host is exiting.
pub fn claim_or_activate() -> io::Result<Option<OwnedHandle>> {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        // SAFETY: default security, no ownership, static UTF-16 name. The
        // non-inheritable handle belongs only to this launcher.
        let (raw, status) = unsafe {
            let raw = CreateMutexW(null(), 0, w!("Local\\io.github.haotemans.gewu.desktop"));
            (raw, GetLastError())
        };
        if raw.is_null() {
            return Err(io::Error::from_raw_os_error(status as i32));
        }
        // SAFETY: CreateMutexW returned a fresh handle, transferred once.
        let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
        if status != ERROR_ALREADY_EXISTS {
            return Ok(Some(handle));
        }
        drop(handle);
        if activate() || Instant::now() >= deadline {
            return Ok(None);
        }
        thread::sleep(Duration::from_millis(50));
    }
}

fn windows() -> impl Iterator<Item = HWND> {
    let mut previous = null_mut();
    std::iter::from_fn(move || {
        // SAFETY: search top-level windows by static class, without a title.
        previous = unsafe { FindWindowExW(null_mut(), previous, w!("NshWindow"), null()) };
        (!previous.is_null()).then_some(previous)
    })
}

fn activate() -> bool {
    // NSH 0.10.1 marks its hidden host with nsh.app.<id> for singleInstance.
    // The visible workbench is a separate window on that same UI thread.
    // SAFETY: Win32 validates the handles even if the window closed meanwhile.
    unsafe {
        let Some(host) = windows()
            .find(|&hwnd| !GetPropW(hwnd, w!("nsh.app.io.github.haotemans.gewu")).is_null())
        else {
            return false;
        };
        let thread = GetWindowThreadProcessId(host, null_mut());
        let Some(main) = windows().find(|&hwnd| {
            thread != 0
                && GetWindowThreadProcessId(hwnd, null_mut()) == thread
                && IsWindowVisible(hwnd) != 0
        }) else {
            return false;
        };
        if IsIconic(main) != 0 {
            ShowWindowAsync(main, SW_RESTORE);
        }
        SetForegroundWindow(main);
        true
    }
}
