//! Writes small but real PDFs, so tests go through MuPDF like the app does.

/// One string per page; each line of it becomes a printed line. A line starting with
/// "# " is printed as a heading, and one starting with "* " in bold.
pub fn pdf(pages: &[impl AsRef<str>]) -> Vec<u8> {
    let mut objects: Vec<String> = vec!["<< /Type /Catalog /Pages 2 0 R >>".into(), String::new()];
    objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into());
    objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>".into());
    let mut kids = String::new();
    for page in pages {
        let mut stream = String::from("BT 11 TL 50 760 Td\n");
        for line in page.as_ref().lines() {
            let safe = line
                .replace('\\', "\\\\")
                .replace('(', "\\(")
                .replace(')', "\\)");
            let (font, size, safe) = match (safe.strip_prefix("# "), safe.strip_prefix("* ")) {
                (Some(heading), _) => ("F2", 14, heading),
                (_, Some(bold)) => ("F2", 8, bold),
                _ => ("F1", 9, safe.as_str()),
            };
            stream.push_str(&format!("/{font} {size} Tf ({safe}) Tj T*\n"));
        }
        stream.push_str("ET");
        let id = objects.len() + 1;
        kids.push_str(&format!("{id} 0 R "));
        objects.push(format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] \
             /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents {} 0 R >>",
            id + 1
        ));
        objects.push(format!(
            "<< /Length {} >>\nstream\n{stream}\nendstream",
            stream.len()
        ));
    }
    objects[1] = format!("<< /Type /Pages /Kids [{kids}] /Count {} >>", pages.len());

    let mut out = String::from("%PDF-1.4\n");
    let mut offsets = Vec::new();
    for (i, body) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.push_str(&format!("{} 0 obj\n{body}\nendobj\n", i + 1));
    }
    let xref = out.len();
    out.push_str(&format!(
        "xref\n0 {}\n0000000000 65535 f \n",
        objects.len() + 1
    ));
    for offset in offsets {
        out.push_str(&format!("{offset:010} 00000 n \n"));
    }
    out.push_str(&format!(
        "trailer << /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objects.len() + 1
    ));
    out.into_bytes()
}
