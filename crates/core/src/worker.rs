//! Reads PDFs in separate processes.
//!
//! Threads sharing one MuPDF queue for its memory lock, so more of them make an
//! import slower. Processes share nothing. They also contain the damage: a PDF
//! that crashes or hangs MuPDF costs that one file, not the app.
//!
//! Messages are a little-endian u32 length, then that many bytes. A request is
//! one JSON message. An answer is two: JSON, then raw bytes (often none).

use std::ffi::OsString;
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::time::Duration;

use crossbeam_channel::{Receiver, RecvTimeoutError};
use mupdf::Document;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::pdf::{self, Letters, PageText, PdfError};

const TIME_LIMIT: Duration = Duration::from_secs(180);
/// Replaced after this many requests, to give back memory MuPDF has cached.
const REQUESTS_PER_PROCESS: usize = 200;

/// How to start a process that calls [`serve_pdf_worker`].
#[derive(Debug, Clone)]
pub struct WorkerCommand {
    pub program: PathBuf,
    pub args: Vec<OsString>,
}

#[derive(Debug, Serialize, Deserialize)]
struct Request {
    path: PathBuf,
    want: Want,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Want {
    Text,
    Sizes,
    Letters { page: i64 },
    Image { page: i64, width: u32 },
}

type Answer = (Result<Value, String>, Vec<u8>);

/// The documents last used, newest last, so that turning their pages does not reopen them.
type Open = Vec<(PathBuf, Document)>;
/// Two can be read side by side.
const KEEP_OPEN: usize = 2;

/// The worker's side: answer requests until the app closes the pipe or exits.
pub fn serve_pdf_worker() -> io::Result<()> {
    let mut input = BufReader::new(io::stdin().lock());
    let mut output = BufWriter::new(io::stdout().lock());
    let mut open = Open::new();
    while let Ok(request) = receive(&mut input) {
        let (json, bytes) = answer(&serde_json::from_slice(&request)?, &mut open);
        send(&mut output, &serde_json::to_vec(&json)?)?;
        send(&mut output, &bytes)?;
    }
    Ok(())
}

fn answer(request: &Request, open: &mut Open) -> Answer {
    match try_answer(request, open) {
        Ok((json, bytes)) => (Ok(json), bytes),
        Err(e) => (Err(e.to_string()), vec![]),
    }
}

fn try_answer(request: &Request, open: &mut Open) -> Result<(Value, Vec<u8>), PdfError> {
    let this = match open.iter().position(|(path, _)| *path == request.path) {
        Some(i) => open.remove(i),
        None => {
            if open.len() == KEEP_OPEN {
                open.remove(0);
            }
            (request.path.clone(), pdf::open(&request.path)?)
        }
    };
    open.push(this);
    let doc = &open[open.len() - 1].1;
    let json = |v: serde_json::Result<Value>| v.map_err(|e| PdfError::Unreadable(e.to_string()));
    Ok(match request.want {
        Want::Text => (json(serde_json::to_value(pdf::text(doc)?))?, vec![]),
        Want::Sizes => (json(serde_json::to_value(pdf::sizes(doc)?))?, vec![]),
        Want::Letters { page } => (
            json(serde_json::to_value(pdf::letters(doc, page)?))?,
            vec![],
        ),
        Want::Image { page, width } => (Value::Null, pdf::image(doc, page, width)?),
    })
}

/// The app's side. Used by one thread at a time.
pub struct PdfReader {
    command: Option<WorkerCommand>,
    process: Option<Process>,
}

struct Process {
    child: Child,
    requests: ChildStdin,
    answers: Receiver<Answer>,
    served: usize,
}

impl PdfReader {
    /// Without a command, files are read inside this process.
    pub fn new(command: Option<WorkerCommand>) -> Self {
        Self {
            command,
            process: None,
        }
    }

    /// Raw text of every page, and what stands out on it.
    pub fn text(&mut self, path: &Path) -> Result<Vec<PageText>, String> {
        Ok(self.ask(path, Want::Text)?.0)
    }

    pub fn sizes(&mut self, path: &Path) -> Result<Vec<(f32, f32)>, String> {
        Ok(self.ask(path, Want::Sizes)?.0)
    }

    pub fn letters(&mut self, path: &Path, page: i64) -> Result<Letters, String> {
        Ok(self.ask(path, Want::Letters { page })?.0)
    }

    pub fn image(&mut self, path: &Path, page: i64, width: u32) -> Result<Vec<u8>, String> {
        Ok(self.ask::<()>(path, Want::Image { page, width })?.1)
    }

    fn ask<T: DeserializeOwned>(
        &mut self,
        path: &Path,
        want: Want,
    ) -> Result<(T, Vec<u8>), String> {
        let request = Request {
            path: path.to_path_buf(),
            want,
        };
        let (json, bytes) = match self.command.clone() {
            None => answer(&request, &mut Open::new()),
            Some(command) => self.send_to_process(&command, &request)?,
        };
        let value = serde_json::from_value(json?).map_err(|e| e.to_string())?;
        Ok((value, bytes))
    }

    fn send_to_process(
        &mut self,
        command: &WorkerCommand,
        request: &Request,
    ) -> Result<Answer, String> {
        let request =
            serde_json::to_vec(request).map_err(|_| "file name is not valid text".to_string())?;
        self.process.take_if(|p| p.served >= REQUESTS_PER_PROCESS);
        let process = match &mut self.process {
            Some(p) => p,
            none => none.insert(
                Process::start(command).map_err(|e| format!("could not start PDF reader: {e}"))?,
            ),
        };
        process.served += 1;
        let answer = match send(&mut process.requests, &request) {
            Ok(()) => process.answers.recv_timeout(TIME_LIMIT),
            Err(_) => Err(RecvTimeoutError::Disconnected),
        };
        answer.map_err(|e| {
            self.process = None;
            match e {
                RecvTimeoutError::Timeout => "took too long to read".into(),
                RecvTimeoutError::Disconnected => "the PDF reader crashed on this file".into(),
            }
        })
    }
}

impl Process {
    fn start(command: &WorkerCommand) -> io::Result<Self> {
        let mut child = Command::new(&command.program)
            .args(&command.args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let requests = child.stdin.take().expect("stdin is piped");
        let mut output = BufReader::new(child.stdout.take().expect("stdout is piped"));
        let (tx, answers) = crossbeam_channel::unbounded();
        std::thread::spawn(move || {
            while let (Ok(json), Ok(bytes)) = (receive(&mut output), receive(&mut output)) {
                let Ok(json) = serde_json::from_slice(&json) else {
                    break;
                };
                if tx.send((json, bytes)).is_err() {
                    break;
                }
            }
        });
        Ok(Self {
            child,
            requests,
            answers,
            served: 0,
        })
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn send(to: &mut impl Write, bytes: &[u8]) -> io::Result<()> {
    let length = u32::try_from(bytes.len()).map_err(io::Error::other)?;
    to.write_all(&length.to_le_bytes())?;
    to.write_all(bytes)?;
    to.flush()
}

fn receive(from: &mut impl Read) -> io::Result<Vec<u8>> {
    let mut length = [0; 4];
    from.read_exact(&mut length)?;
    let length = u64::from(u32::from_le_bytes(length));
    let mut bytes = Vec::new();
    if from.take(length).read_to_end(&mut bytes)? as u64 != length {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    Ok(bytes)
}
