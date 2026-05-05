//! Windows Job Objects wrapper. Each JobHandle creates a fresh Win32 job
//! configured with KILL_ON_JOB_CLOSE; assigning a process to the job binds
//! that process and any descendants it spawns. TerminateJobObject kills
//! the whole tree atomically; dropping the JobHandle closes the last handle
//! to the job, which fires KILL_ON_JOB_CLOSE — same effect, lazy semantics.
//!
//! This module is the fix for the Plan 3 smoke-test PARTIAL: Task Manager
//! killing claude.exe leaves descendant cmd.exe / claude-tool.exe processes
//! orphaned. Job Objects bind the entire process tree so a single
//! terminate-or-close kills everything.

#![cfg(target_os = "windows")]

use anyhow::{anyhow, Result};
use std::ffi::c_void;
use std::{io, mem, ptr};
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};

pub struct JobHandle {
    handle: HANDLE,
}

impl JobHandle {
    pub fn new() -> Result<Self> {
        let handle = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
        if handle.is_null() {
            return Err(anyhow!("CreateJobObjectW: {}", io::Error::last_os_error()));
        }

        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { mem::zeroed() };
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

        let ok = unsafe {
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const c_void,
                mem::size_of_val(&info) as u32,
            )
        };
        if ok == 0 {
            let err = io::Error::last_os_error();
            unsafe { CloseHandle(handle) };
            return Err(anyhow!("SetInformationJobObject: {}", err));
        }

        Ok(Self { handle })
    }

    pub fn assign_pid(&self, pid: u32) -> Result<()> {
        let proc = unsafe { OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid) };
        if proc.is_null() {
            return Err(anyhow!("OpenProcess({pid}): {}", io::Error::last_os_error()));
        }
        let ok = unsafe { AssignProcessToJobObject(self.handle, proc) };
        let assign_err = io::Error::last_os_error();
        unsafe { CloseHandle(proc) };
        if ok == 0 {
            return Err(anyhow!("AssignProcessToJobObject: {}", assign_err));
        }
        Ok(())
    }

    pub fn terminate(&self) -> Result<()> {
        let ok = unsafe { TerminateJobObject(self.handle, 1) };
        if ok == 0 {
            return Err(anyhow!("TerminateJobObject: {}", io::Error::last_os_error()));
        }
        Ok(())
    }
}

impl Drop for JobHandle {
    fn drop(&mut self) {
        // Closing the last handle to a KILL_ON_JOB_CLOSE job terminates every
        // assigned process. Errors here are unactionable; ignore.
        unsafe { CloseHandle(self.handle) };
    }
}

// HANDLE is a kernel handle (kernel object manager guards thread safety).
// Sending or sharing across threads is safe.
unsafe impl Send for JobHandle {}
unsafe impl Sync for JobHandle {}
