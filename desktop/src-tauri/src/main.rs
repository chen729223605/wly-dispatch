#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::{ipc::Channel, Emitter, Manager, State, WindowEvent};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[derive(Default, Clone)]
struct Worker(Arc<Mutex<Option<ChildStdin>>>);

fn engine_directory(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let beside_exe = std::env::current_exe().ok().and_then(|path| path.parent().map(Path::to_path_buf));
    let resources = app.path().resource_dir().ok();
    for directory in [beside_exe, resources].into_iter().flatten() {
        let engine = directory.join("engine");
        if engine.join("node.exe").is_file() && engine.join("desktop").join("worker").join("desktop-worker.mjs").is_file() {
            return Ok(engine);
        }
    }
    Err("找不到随应用附带的任务引擎。请完整解压 ZIP，或重新安装应用。".into())
}

#[tauri::command]
fn start_run(app: tauri::AppHandle, worker: State<'_, Worker>, request: Value, on_event: Channel<Value>) -> Result<(), String> {
    let engine = engine_directory(&app)?;
    let mut slot = worker.0.lock().map_err(|_| "后台状态不可用")?;
    if slot.is_some() {
        return Err("已有日常任务正在运行".into());
    }
    let mut command = Command::new(engine.join("node.exe"));
    command
        .arg(engine.join("desktop").join("worker").join("desktop-worker.mjs"))
        .current_dir(&engine)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    let mut child = command.spawn().map_err(|error| format!("无法启动任务后台：{error}"))?;
    let mut input = child.stdin.take().expect("piped stdin");
    let output = child.stdout.take().expect("piped stdout");
    if let Err(error) = writeln!(input, "{}", json!({"type":"start", "request": request})).and_then(|_| input.flush()) {
        drop(input);
        let _ = child.wait();
        return Err(format!("无法发送执行指令：{error}"));
    }
    *slot = Some(input);
    let state = worker.0.clone();
    thread::spawn(move || {
        let mut finished = None;
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            if let Ok(event) = serde_json::from_str::<Value>(&line) {
                if event["type"] == "finished" {
                    finished = Some(event);
                } else {
                    let _ = on_event.send(event);
                }
            }
        }
        let exit = child.wait().ok().and_then(|status| status.code());
        if let Ok(mut slot) = state.lock() {
            *slot = None;
        }
        let _ = on_event.send(finished.unwrap_or_else(|| json!({
            "type": "finished", "status": "failed", "reason": format!("任务后台意外退出（{:?}），请在游戏中核对当前任务。", exit)
        })));
    });
    Ok(())
}

#[tauri::command]
fn stop_run(worker: State<'_, Worker>) -> Result<(), String> {
    if let Some(input) = worker.0.lock().map_err(|_| "后台状态不可用")?.as_mut() {
        writeln!(input, "{{\"type\":\"stop\"}}")
            .and_then(|_| input.flush())
            .map_err(|error| format!("无法通知任务后台：{error}"))?;
    }
    Ok(())
}

#[cfg(windows)]
fn show_startup_error(error: &str) {
    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(parent: isize, text: *const u16, caption: *const u16, kind: u32) -> i32;
    }
    let text = format!("桌面窗口无法启动。请确认已安装 Microsoft Edge WebView2，或使用附带 WebView2 引导程序的安装版。\n\n{error}")
        .encode_utf16().chain(std::iter::once(0)).collect::<Vec<_>>();
    let title = "卧龙吟日常助手".encode_utf16().chain(std::iter::once(0)).collect::<Vec<_>>();
    unsafe { MessageBoxW(0, text.as_ptr(), title.as_ptr(), 0x10); }
}

fn main() {
    let result = tauri::Builder::default()
        .manage(Worker::default())
        .invoke_handler(tauri::generate_handler![start_run, stop_run])
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let worker = window.state::<Worker>();
                if let Ok(mut slot) = worker.0.lock() {
                    if let Some(input) = slot.as_mut() {
                        api.prevent_close();
                        let _ = writeln!(input, "{{\"type\":\"stop\"}}").and_then(|_| input.flush());
                        let _ = window.emit("deferred-close", ());
                    }
                };
            }
        })
        .run(tauri::generate_context!());
    if let Err(error) = result {
        #[cfg(windows)]
        show_startup_error(&error.to_string());
        #[cfg(not(windows))]
        eprintln!("{error}");
    }
}
