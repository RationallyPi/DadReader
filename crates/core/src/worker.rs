//! Reads PDFs in separate processes.
//!
//! Threads sharing one MuPDF queue for its memory lock, so more of them make an
//! import slower. Processes share nothing. They also contain the damage: a PDF
//! that crashes or hangs MuPDF costs that one file, not the app.
//!
//! Messages both ways are a little-endian u32 length, then that many bytes.

use std::ffi::OsString;
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::time::Duration;

use crossbeam_channel::{Receiver, RecvTimeoutError};

use crate::pdf;

const TIME_LIMIT: Duration = Duration::from_secs(180);
/// Replaced after this many files, to give back memory MuPDF has cached.
const FILES_PER_PROCESS: usize = 200;

/// How to start a process that calls [`serve_pdf_worker`].
#[derive(Debug, Clone)]
pub struct WorkerCommand {
    pub program: PathBuf,
    pub args: Vec<OsString>,
}

type Answer = Result<Vec<String>, String>;

/// The worker's side: answer requests until the app closes the pipe or exits.
pub fn serve_pdf_worker() -> io::Result<()> {
    let mut input = BufReader::new(io::stdin().lock());
    let mut output = BufWriter::new(io::stdout().lock());
    while let Ok(request) = receive(&mut input) {
        let path = String::from_utf8_lossy(&request).into_owned();
        let answer: Answer = pdf::extract(Path::new(&path)).map_err(|e| e.to_string());
        send(&mut output, &serde_json::to_vec(&answer)?)?;
    }
    Ok(())
}

/// The app's side. Each importing thread has one.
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

    pub fn extract(&mut self, path: &Path) -> Answer {
        let Some(command) = &self.command else {
            return pdf::extract(path).map_err(|e| e.to_string());
        };
        let name = path.to_str().ok_or("file name is not valid text")?;
        self.process.take_if(|p| p.served >= FILES_PER_PROCESS);
        let process = match &mut self.process {
            Some(p) => p,
            none => none.insert(
                Process::start(command).map_err(|e| format!("could not start PDF reader: {e}"))?,
            ),
        };
        process.served += 1;
        let answer = match send(&mut process.requests, name.as_bytes()) {
            Ok(()) => process.answers.recv_timeout(TIME_LIMIT),
            Err(_) => Err(RecvTimeoutError::Disconnected),
        };
        answer.unwrap_or_else(|e| {
            self.process = None;
            Err(match e {
                RecvTimeoutError::Timeout => "took too long to read".into(),
                RecvTimeoutError::Disconnected => "the PDF reader crashed on this file".into(),
            })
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
            while let Ok(bytes) = receive(&mut output) {
                let Ok(answer) = serde_json::from_slice(&bytes) else {
                    break;
                };
                if tx.send(answer).is_err() {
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
