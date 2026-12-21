//! Adaptación de CV preservando formato: carga (`.docx`, `.tex`, `.md`), propuesta de
//! cambios (IA o mock), diff lado a lado y exportación (`CV_<Empresa>_<Fecha>.<ext>`,
//! con PDF opcional vía LibreOffice o pdflatex).

pub mod docx;
pub mod latex;
pub mod tailor;

use crate::normalize::{sanitize_filename_component, truncate_chars};
use serde::{Deserialize, Serialize};
use similar::{ChangeTag, TextDiff};
use std::path::{Path, PathBuf};
use std::process::Command;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum CvError {
    #[error("formato de CV no soportado: {0} (usa .docx, .tex o .md)")]
    UnsupportedFormat(String),
    #[error("error de E/S: {0}")]
    Io(String),
    #[error("DOCX inválido: {0}")]
    Docx(String),
    #[error("LaTeX inválido: {0}")]
    Latex(String),
    #[error("IA: {0}")]
    Llm(String),
    #[error("exportación fallida: {0}")]
    Export(String),
}

impl From<std::io::Error> for CvError {
    fn from(e: std::io::Error) -> Self {
        CvError::Io(e.to_string())
    }
}

impl From<zip::result::ZipError> for CvError {
    fn from(e: zip::result::ZipError) -> Self {
        CvError::Docx(e.to_string())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CvFormat {
    Docx,
    Latex,
    Markdown,
}

impl CvFormat {
    pub fn from_path(path: &Path) -> Option<Self> {
        let ext = path.extension()?.to_str()?.to_ascii_lowercase();
        match ext.as_str() {
            "docx" => Some(Self::Docx),
            "tex" => Some(Self::Latex),
            "md" | "markdown" => Some(Self::Markdown),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Docx => "docx",
            Self::Latex => "tex",
            Self::Markdown => "md",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "docx" => Some(Self::Docx),
            "tex" | "latex" => Some(Self::Latex),
            "md" | "markdown" => Some(Self::Markdown),
            _ => None,
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Docx => "docx",
            Self::Latex => "tex",
            Self::Markdown => "md",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Docx => "Word (.docx)",
            Self::Latex => "LaTeX (.tex)",
            Self::Markdown => "Markdown (.md)",
        }
    }
}

/// Documento de CV cargado en memoria, listo para adaptar y exportar.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CvDocument {
    pub path: String,
    pub format: CvFormat,
    /// Texto extraído para vista previa, prompts y diff.
    pub extracted_text: String,
    /// `.docx`: texto de todos los párrafos (el índice es la posición real).
    #[serde(default)]
    pub paragraphs: Vec<String>,
    /// `.tex`: preámbulo / cuerpo / sufijo.
    #[serde(default)]
    pub preamble: Option<String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub suffix: Option<String>,
    /// Bytes originales del `.docx` (necesarios para reescribir preservando formato).
    #[serde(skip)]
    pub docx_bytes: Option<Vec<u8>>,
}

impl CvDocument {
    /// Carga un CV desde disco (`.docx`, `.tex` o `.md`).
    pub fn load(path: &Path) -> Result<Self, CvError> {
        let format = CvFormat::from_path(path)
            .ok_or_else(|| CvError::UnsupportedFormat(path.display().to_string()))?;
        let path_str = path.display().to_string();
        match format {
            CvFormat::Docx => {
                let bytes = std::fs::read(path)?;
                let xml = docx::read_document_xml(&bytes)?;
                let paragraphs = docx::extract_paragraphs(&xml)?;
                let extracted_text = paragraphs
                    .iter()
                    .filter(|p| !p.trim().is_empty())
                    .cloned()
                    .collect::<Vec<_>>()
                    .join("\n");
                if extracted_text.trim().is_empty() {
                    return Err(CvError::Docx(
                        "el .docx no tiene texto extraíble en word/document.xml".into(),
                    ));
                }
                Ok(Self {
                    path: path_str,
                    format,
                    extracted_text,
                    paragraphs,
                    preamble: None,
                    body: None,
                    suffix: None,
                    docx_bytes: Some(bytes),
                })
            }
            CvFormat::Latex => {
                let raw = std::fs::read_to_string(path)
                    .map_err(|e| CvError::Io(format!("no se pudo leer {}: {e}", path.display())))?;
                let parts = latex::split_latex(&raw)?;
                Ok(Self {
                    path: path_str,
                    format,
                    extracted_text: raw,
                    paragraphs: Vec::new(),
                    preamble: Some(parts.preamble),
                    body: Some(parts.body),
                    suffix: Some(parts.suffix),
                    docx_bytes: None,
                })
            }
            CvFormat::Markdown => {
                let raw = std::fs::read_to_string(path)
                    .map_err(|e| CvError::Io(format!("no se pudo leer {}: {e}", path.display())))?;
                Ok(Self {
                    path: path_str,
                    format,
                    extracted_text: raw.clone(),
                    paragraphs: Vec::new(),
                    preamble: None,
                    body: Some(raw),
                    suffix: None,
                    docx_bytes: None,
                })
            }
        }
    }

    /// Párrafos no vacíos del `.docx` con su índice real.
    pub fn indexed_paragraphs(&self) -> Vec<(usize, &str)> {
        self.paragraphs
            .iter()
            .enumerate()
            .filter(|(_, p)| !p.trim().is_empty())
            .map(|(i, p)| (i, p.as_str()))
            .collect()
    }

    pub fn file_name(&self) -> String {
        Path::new(&self.path)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| self.path.clone())
    }
}

/// Cambio propuesto sobre un párrafo de `.docx` (el índice es el real del documento).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ParagraphEdit {
    pub paragraph_index: usize,
    pub original: String,
    pub new_text: String,
}

/// Propuesta de CV adaptado lista para revisar (editable) y exportar.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CvProposal {
    pub format: CvFormat,
    /// `.docx`: ediciones por párrafo.
    #[serde(default)]
    pub edits: Vec<ParagraphEdit>,
    /// `.tex`: cuerpo propuesto (sin preámbulo); `.md`: contenido completo.
    #[serde(default)]
    pub body: Option<String>,
    /// Explicación de los cambios y avisos.
    #[serde(default)]
    pub notes: Vec<String>,
    #[serde(default)]
    pub model_used: String,
}

impl CvProposal {
    /// Texto final del CV tras aplicar la propuesta (lo que se verá en el diff).
    pub fn proposed_text(&self, doc: &CvDocument) -> String {
        match doc.format {
            CvFormat::Docx => {
                let mut paragraphs = doc.paragraphs.clone();
                for edit in &self.edits {
                    if let Some(slot) = paragraphs.get_mut(edit.paragraph_index) {
                        *slot = edit.new_text.clone();
                    }
                }
                paragraphs
                    .iter()
                    .filter(|p| !p.trim().is_empty())
                    .cloned()
                    .collect::<Vec<_>>()
                    .join("\n")
            }
            CvFormat::Latex => {
                let preamble = doc.preamble.as_deref().unwrap_or("");
                let body = self
                    .body
                    .as_deref()
                    .or(doc.body.as_deref())
                    .unwrap_or("");
                let suffix = doc.suffix.as_deref().unwrap_or("\\end{document}\n");
                format!("{preamble}{body}{suffix}")
            }
            CvFormat::Markdown => self
                .body
                .clone()
                .unwrap_or_else(|| doc.extracted_text.clone()),
        }
    }

    /// `true` si la propuesta no cambia el texto del CV.
    pub fn is_noop(&self, doc: &CvDocument) -> bool {
        self.proposed_text(doc).trim() == doc.extracted_text.trim()
    }
}

/// Línea de diff lado a lado.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffLine {
    /// `equal` | `delete` | `insert`
    pub tag: String,
    pub old: Option<String>,
    pub new: Option<String>,
}

/// Diff por líneas entre el texto original y el propuesto.
pub fn diff_lines(old: &str, new: &str) -> Vec<DiffLine> {
    let diff = TextDiff::from_lines(old, new);
    let mut out = Vec::new();
    for change in diff.iter_all_changes() {
        let value = change
            .value()
            .trim_end_matches(['\n', '\r'])
            .to_string();
        let (tag, o, n) = match change.tag() {
            ChangeTag::Delete => ("delete", Some(value), None),
            ChangeTag::Insert => ("insert", None, Some(value)),
            ChangeTag::Equal => ("equal", Some(value.clone()), Some(value)),
        };
        out.push(DiffLine {
            tag: tag.to_string(),
            old: o,
            new: n,
        });
    }
    out
}

/// Resultado de exportar un CV adaptado.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportedCv {
    pub output_path: String,
    pub pdf_path: Option<String>,
    pub notice: Option<String>,
    pub diff_json: String,
}

/// Busca un ejecutable en `PATH` (en Windows prueba también `.exe`).
pub fn find_in_path(names: &[&str]) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    let exts: Vec<String> = if cfg!(windows) {
        std::env::var("PATHEXT")
            .unwrap_or_else(|_| ".EXE;.CMD;.BAT".to_string())
            .split(';')
            .filter(|e| !e.is_empty())
            .map(|e| e.to_ascii_lowercase())
            .collect()
    } else {
        vec![String::new()]
    };
    for dir in std::env::split_paths(&path_var) {
        for name in names {
            for ext in &exts {
                let candidate = if cfg!(windows) && !name.to_ascii_lowercase().ends_with(".exe") {
                    dir.join(format!("{name}{ext}"))
                } else {
                    dir.join(name)
                };
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

fn convert_docx_to_pdf(bin: &Path, docx_path: &Path, out_dir: &Path) -> Result<String, String> {
    let output = Command::new(bin)
        .arg("--headless")
        .arg("--convert-to")
        .arg("pdf")
        .arg("--outdir")
        .arg(out_dir)
        .arg(docx_path)
        .output()
        .map_err(|e| format!("no se pudo ejecutar LibreOffice: {e}"))?;
    let pdf = docx_path.with_extension("pdf");
    if output.status.success() && pdf.is_file() {
        Ok(pdf.display().to_string())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr);
        Err(format!(
            "LibreOffice terminó con {}: {}",
            output.status,
            truncate_chars(stderr.trim(), 200)
        ))
    }
}

fn compile_latex_to_pdf(bin: &Path, tex_src: &str, output_path: &Path) -> Result<String, String> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = std::env::temp_dir().join(format!("cljr_tex_{}_{stamp}", std::process::id()));
    std::fs::create_dir_all(&tmp).map_err(|e| format!("no se pudo crear directorio temporal: {e}"))?;
    let tex_file = tmp.join("cv.tex");
    std::fs::write(&tex_file, tex_src).map_err(|e| format!("no se pudo escribir cv.tex: {e}"))?;
    let mut last_status = String::new();
    for _ in 0..2 {
        let output = Command::new(bin)
            .arg("-interaction=nonstopmode")
            .arg("-halt-on-error")
            .arg("-file-line-error")
            .arg("cv.tex")
            .current_dir(&tmp)
            .output()
            .map_err(|e| format!("no se pudo ejecutar pdflatex: {e}"))?;
        last_status = format!("{}", output.status);
        if !output.status.success() {
            break;
        }
    }
    let pdf = tmp.join("cv.pdf");
    let result = if pdf.is_file() {
        let target = output_path.with_extension("pdf");
        std::fs::copy(&pdf, &target)
            .map(|_| target.display().to_string())
            .map_err(|e| format!("no se pudo copiar el PDF: {e}"))
    } else {
        let log_tail = std::fs::read_to_string(tmp.join("cv.log"))
            .map(|l| {
                let start = l.len().saturating_sub(600);
                l[start..].to_string()
            })
            .unwrap_or_default();
        Err(format!(
            "pdflatex falló ({last_status}): {}",
            truncate_chars(log_tail.trim(), 300)
        ))
    };
    let _ = std::fs::remove_dir_all(&tmp);
    result
}

/// Exporta el CV adaptado a `output_dir/CV_<Empresa>_<Fecha>.<ext>`.
/// - `.docx`: reescribe solo los párrafos editados; PDF opcional con LibreOffice (`soffice`).
/// - `.tex`: preámbulo original + cuerpo propuesto; PDF con `pdflatex` si está instalado.
/// - `.md`: se guarda tal cual.
pub fn export_cv(
    doc: &CvDocument,
    proposal: &CvProposal,
    output_dir: &Path,
    company: &str,
    date_compact: &str,
) -> Result<ExportedCv, CvError> {
    std::fs::create_dir_all(output_dir)?;
    let company_raw = if company.trim().is_empty() {
        "Empresa"
    } else {
        company.trim()
    };
    let company_part = sanitize_filename_component(company_raw);
    let final_text = proposal.proposed_text(doc);
    let diffs = diff_lines(&doc.extracted_text, &final_text);
    let diff_json = serde_json::to_string(&diffs).unwrap_or_else(|_| "[]".into());

    let file_name = format!(
        "CV_{company_part}_{date_compact}.{}",
        doc.format.extension()
    );
    let output_path = output_dir.join(file_name);
    let mut pdf_path: Option<String> = None;
    let mut notice: Option<String> = None;

    match doc.format {
        CvFormat::Docx => {
            let original = doc
                .docx_bytes
                .as_deref()
                .ok_or_else(|| CvError::Docx("faltan los bytes originales del .docx".into()))?;
            let edits: Vec<(usize, String)> = proposal
                .edits
                .iter()
                .filter(|e| e.new_text != e.original)
                .map(|e| (e.paragraph_index, e.new_text.clone()))
                .collect();
            let xml = docx::read_document_xml(original)?;
            let new_xml = docx::rewrite_document_xml(&xml, &edits)?;
            let bytes = docx::write_docx_with_xml(original, &new_xml)?;
            std::fs::write(&output_path, &bytes)?;
            match find_in_path(&["soffice", "libreoffice"]) {
                Some(bin) => match convert_docx_to_pdf(&bin, &output_path, output_dir) {
                    Ok(p) => pdf_path = Some(p),
                    Err(e) => {
                        notice = Some(format!(
                            "Se guardó el .docx; no se pudo generar el PDF con LibreOffice: {e}"
                        ))
                    }
                },
                None => {
                    notice = Some(
                        "LibreOffice (soffice) no está instalado: se guardó solo el .docx (sin PDF)."
                            .into(),
                    )
                }
            }
        }
        CvFormat::Latex => {
            let body = proposal
                .body
                .clone()
                .or_else(|| doc.body.clone())
                .unwrap_or_default();
            latex::sanitize_body(&body)?;
            let preamble = doc.preamble.as_deref().unwrap_or("");
            let suffix = doc.suffix.as_deref().unwrap_or("\\end{document}\n");
            let full = format!("{preamble}{body}{suffix}");
            std::fs::write(&output_path, full.as_bytes())?;
            match find_in_path(&["pdflatex"]) {
                Some(bin) => match compile_latex_to_pdf(&bin, &full, &output_path) {
                    Ok(p) => pdf_path = Some(p),
                    Err(e) => {
                        notice = Some(format!(
                            "Se guardó el .tex; no se pudo compilar el PDF con pdflatex: {e}"
                        ))
                    }
                },
                None => {
                    notice = Some(
                        "pdflatex no está instalado: se guardó solo el .tex (sin PDF).".into(),
                    )
                }
            }
        }
        CvFormat::Markdown => {
            let content = proposal.body.clone().unwrap_or(final_text.clone());
            std::fs::write(&output_path, content.as_bytes())?;
            notice = Some("Los CV en Markdown se guardan sin exportación automática a PDF.".into());
        }
    }

    Ok(ExportedCv {
        output_path: output_path.display().to_string(),
        pdf_path,
        notice,
        diff_json,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_temp(name: &str, content: &[u8]) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cljr_cv_test_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join(name);
        std::fs::write(&p, content).unwrap();
        p
    }

    #[test]
    fn diff_por_lineas() {
        let d = diff_lines("Perfil\nRust\n", "Perfil\nRust y Python\n");
        assert_eq!(d[0].tag, "equal");
        assert_eq!(d[1].tag, "delete");
        assert_eq!(d[1].old.as_deref(), Some("Rust"));
        assert_eq!(d[2].tag, "insert");
        assert_eq!(d[2].new.as_deref(), Some("Rust y Python"));
    }

    #[test]
    fn carga_markdown_y_exporta() {
        let p = write_temp("cv.md", b"# Juan\n\nAnalista Programador\n");
        let doc = CvDocument::load(&p).unwrap();
        assert_eq!(doc.format, CvFormat::Markdown);
        assert!(doc.extracted_text.contains("Analista Programador"));
        let proposal = CvProposal {
            format: CvFormat::Markdown,
            edits: vec![],
            body: Some("# Juan\n\nAnalista Programador\n\nEnfoque en Rust.\n".into()),
            notes: vec![],
            model_used: "test".into(),
        };
        assert!(!proposal.is_noop(&doc));
        let outdir = std::env::temp_dir().join(format!("cljr_cv_out_{}", std::process::id()));
        let exported = export_cv(&doc, &proposal, &outdir, "ACME SpA", "20261220").unwrap();
        assert!(exported.output_path.ends_with("CV_ACME_SpA_20261220.md"));
        let saved = std::fs::read_to_string(&exported.output_path).unwrap();
        assert!(saved.contains("Enfoque en Rust."));
        assert!(exported.diff_json.contains("insert"));
    }

    #[test]
    fn carga_tex_y_exporta_con_preambulo_intacto() {
        let src = "\\documentclass{article}\n\\usepackage[margin=2cm]{geometry}\n\\begin{document}\n\\section{Perfil}\nAnalista Programador\n\\end{document}\n";
        let p = write_temp("cv.tex", src.as_bytes());
        let doc = CvDocument::load(&p).unwrap();
        assert_eq!(doc.format, CvFormat::Latex);
        assert!(doc.preamble.as_ref().unwrap().contains("\\usepackage[margin=2cm]{geometry}"));
        assert!(doc.body.as_ref().unwrap().contains("Analista Programador"));
        let proposal = CvProposal {
            format: CvFormat::Latex,
            edits: vec![],
            body: Some("\\section{Perfil}\nAnalista Programador con enfoque en Rust.\n".into()),
            notes: vec![],
            model_used: "test".into(),
        };
        assert!(!proposal.is_noop(&doc));
        let text = proposal.proposed_text(&doc);
        assert!(text.starts_with("\\documentclass{article}"));
        assert!(text.contains("\\usepackage[margin=2cm]{geometry}"));
        assert!(text.contains("enfoque en Rust"));
        assert!(text.trim_end().ends_with("\\end{document}"));
        // Exportación: escribe .tex; el PDF depende de pdflatex (opcional).
        let outdir = std::env::temp_dir().join(format!("cljr_cv_out_tex_{}", std::process::id()));
        let exported = export_cv(&doc, &proposal, &outdir, "BC Tecnología", "20261220").unwrap();
        assert!(exported.output_path.ends_with("CV_BC_Tecnologia_20261220.tex"));
        let saved = std::fs::read_to_string(&exported.output_path).unwrap();
        assert!(saved.contains("\\usepackage[margin=2cm]{geometry}"));
        assert!(saved.contains("enfoque en Rust"));
        // Cuerpo malicioso: se rechaza.
        let bad = CvProposal {
            body: Some("x\n\\end{document}\n\\documentclass{evil}".into()),
            ..proposal.clone()
        };
        assert!(export_cv(&doc, &bad, &outdir, "X", "20261220").is_err());
    }

    #[test]
    fn carga_docx_exporta_y_preserva_otros_archivos() {
        // .docx mínimo con dos párrafos.
        let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let opts = zip::write::SimpleFileOptions::default();
        w.start_file("word/styles.xml", opts).unwrap();
        use std::io::Write as _;
        w.write_all(b"<w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:style w:styleId=\"Normal\"/></w:styles>").unwrap();
        w.start_file("word/document.xml", opts).unwrap();
        w.write_all(br#"<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>JUAN PEREZ</w:t></w:r></w:p><w:p><w:r><w:t>Analista Programador</w:t></w:r></w:p><w:p><w:r><w:t>Experiencia en Python.</w:t></w:r></w:p></w:body></w:document>"#).unwrap();
        let bytes = w.finish().unwrap().into_inner();
        let p = write_temp("cv.docx", &bytes);
        let doc = CvDocument::load(&p).unwrap();
        assert_eq!(doc.format, CvFormat::Docx);
        assert_eq!(doc.indexed_paragraphs().len(), 3);
        let proposal = CvProposal {
            format: CvFormat::Docx,
            edits: vec![ParagraphEdit {
                paragraph_index: 1,
                original: "Analista Programador".into(),
                new_text: "Analista Programador con foco en Rust".into(),
            }],
            body: None,
            notes: vec![],
            model_used: "test".into(),
        };
        assert!(proposal.proposed_text(&doc).contains("foco en Rust"));
        let outdir = std::env::temp_dir().join(format!("cljr_cv_out_docx_{}", std::process::id()));
        let exported = export_cv(&doc, &proposal, &outdir, "Forum Servicios Financieros S.A.", "20261220").unwrap();
        assert!(exported.output_path.ends_with("CV_Forum_Servicios_Financieros_S_A_20261220.docx"));
        let out_bytes = std::fs::read(&exported.output_path).unwrap();
        let xml = docx::read_document_xml(&out_bytes).unwrap();
        let paras = docx::extract_paragraphs(&xml).unwrap();
        assert_eq!(paras[0], "JUAN PEREZ");
        assert_eq!(paras[1], "Analista Programador con foco en Rust");
        assert_eq!(paras[2], "Experiencia en Python.");
        assert!(xml.contains("<w:b/>"));
        // styles.xml intacto
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(&out_bytes)).unwrap();
        let mut styles = String::new();
        use std::io::Read as _;
        archive.by_name("word/styles.xml").unwrap().read_to_string(&mut styles).unwrap();
        assert!(styles.contains("w:styleId=\"Normal\""));
        // El PDF solo existe si LibreOffice está instalado.
        if let Some(pdf) = &exported.pdf_path {
            assert!(Path::new(pdf).is_file());
        } else {
            assert!(exported.notice.is_some());
        }
    }
}
