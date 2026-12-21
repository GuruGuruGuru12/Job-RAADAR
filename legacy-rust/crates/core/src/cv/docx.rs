//! Edición de `.docx` preservando formato: se reescribe únicamente el texto de los
//! `<w:t>` de los párrafos objetivo dentro de `word/document.xml`; el resto del XML
//! (estilos, fuentes, márgenes, tablas, propiedades de run) y los demás archivos del
//! zip se copian sin cambios.

use super::CvError;
use quick_xml::events::{BytesEnd, BytesStart, BytesText, Event};
use quick_xml::{Reader, Writer};
use std::collections::HashMap;
use std::io::{Read, Write};

fn xmlw(e: std::io::Error) -> CvError {
    CvError::Docx(format!("no se pudo escribir XML: {e}"))
}

fn ensure_xml_space(e: &mut BytesStart<'_>, needed: bool) {
    if !needed {
        return;
    }
    let has = e
        .attributes()
        .with_checks(false)
        .any(|a| matches!(a, Ok(a) if a.key.as_ref() == b"xml:space"));
    if !has {
        e.push_attribute(("xml:space", "preserve"));
    }
}

fn needs_preserve(text: &str) -> bool {
    !text.is_empty()
        && (text.starts_with(char::is_whitespace) || text.ends_with(char::is_whitespace))
}

/// Extrae el texto de cada `<w:p>` de `word/document.xml`, en orden de documento.
/// El índice del vector es el índice real del párrafo (se conservan los vacíos).
pub fn extract_paragraphs(xml: &str) -> Result<Vec<String>, CvError> {
    let mut reader = Reader::from_reader(xml.as_bytes());
    reader.config_mut().trim_text(false);
    let mut buf = Vec::new();
    let mut paragraphs: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut in_paragraph = false;
    let mut run_depth = 0usize;
    let mut in_text = false;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                let name = e.name();
                let n = name.as_ref();
                if n == b"w:p" {
                    in_paragraph = true;
                    run_depth = 0;
                    in_text = false;
                    current.clear();
                } else if in_paragraph && n == b"w:r" {
                    run_depth += 1;
                } else if in_paragraph && run_depth > 0 && n == b"w:t" {
                    in_text = true;
                } else if in_paragraph && run_depth > 0 && n == b"w:tab" {
                    current.push('\t');
                } else if in_paragraph && run_depth > 0 && (n == b"w:br" || n == b"w:cr") {
                    current.push('\n');
                } else if in_paragraph && run_depth > 0 && n == b"w:noBreakHyphen" {
                    current.push('-');
                }
            }
            Ok(Event::Empty(e)) => {
                let name = e.name();
                let n = name.as_ref();
                if n == b"w:p" {
                    // Párrafo vacío autocerrado: <w:p/>
                    paragraphs.push(String::new());
                } else if in_paragraph && run_depth > 0 {
                    if n == b"w:tab" {
                        current.push('\t');
                    } else if n == b"w:br" || n == b"w:cr" {
                        current.push('\n');
                    } else if n == b"w:noBreakHyphen" {
                        current.push('-');
                    }
                }
            }
            Ok(Event::Text(e)) => {
                if in_text {
                    let t = e
                        .unescape()
                        .map_err(|err| CvError::Docx(format!("texto XML inválido: {err}")))?;
                    current.push_str(&t);
                }
            }
            Ok(Event::CData(e)) => {
                if in_text {
                    current.push_str(&String::from_utf8_lossy(e.as_ref()));
                }
            }
            Ok(Event::End(e)) => {
                let name = e.name();
                let n = name.as_ref();
                if n == b"w:t" {
                    in_text = false;
                } else if n == b"w:r" && in_paragraph {
                    run_depth = run_depth.saturating_sub(1);
                } else if n == b"w:p" {
                    paragraphs.push(std::mem::take(&mut current));
                    in_paragraph = false;
                    run_depth = 0;
                    in_text = false;
                }
            }
            Ok(Event::Eof) => break,
            Ok(_) => {}
            Err(e) => {
                return Err(CvError::Docx(format!(
                    "XML ilegible en word/document.xml (posición {}): {e}",
                    reader.error_position()
                )))
            }
        }
        buf.clear();
    }
    Ok(paragraphs)
}

/// Reescribe el texto de los párrafos indicados en `word/document.xml`.
/// `edits`: pares `(índice_de_párrafo, nuevo_texto)`. En cada párrafo objetivo el primer
/// `<w:t>` recibe el texto nuevo (conservando su `rPr` y atributos) y los demás `<w:t>`
/// quedan vacíos. Si el párrafo no tenía `<w:t>`, se inserta un `<w:r><w:t>` al final.
pub fn rewrite_document_xml(xml: &str, edits: &[(usize, String)]) -> Result<String, CvError> {
    let map: HashMap<usize, String> = edits.iter().cloned().collect();
    let mut reader = Reader::from_reader(xml.as_bytes());
    reader.config_mut().trim_text(false);
    let mut writer = Writer::new(Vec::with_capacity(xml.len() + 1024));
    let mut buf = Vec::new();

    let mut para_idx: i64 = -1;
    let mut in_paragraph = false;
    let mut in_text = false;
    let mut target: Option<String> = None;
    let mut target_touched = false;
    let mut target_had_t = false;
    let mut replacement: Option<String> = None;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                let name_bytes = e.name().as_ref().to_vec();
                if name_bytes == b"w:p" {
                    para_idx += 1;
                    in_paragraph = true;
                    in_text = false;
                    target = map.get(&(para_idx.max(0) as usize)).cloned();
                    target_touched = false;
                    target_had_t = false;
                    replacement = None;
                    writer.write_event(Event::Start(e)).map_err(xmlw)?;
                } else if name_bytes == b"w:t" {
                    if in_paragraph && target.is_some() {
                        in_text = true;
                        target_had_t = true;
                        let new_text = if !target_touched {
                            target_touched = true;
                            target.clone().unwrap_or_default()
                        } else {
                            String::new()
                        };
                        let preserve = needs_preserve(&new_text);
                        let mut e = e;
                        ensure_xml_space(&mut e, preserve);
                        replacement = Some(new_text);
                        writer.write_event(Event::Start(e)).map_err(xmlw)?;
                    } else {
                        in_text = true;
                        replacement = None;
                        writer.write_event(Event::Start(e)).map_err(xmlw)?;
                    }
                } else {
                    writer.write_event(Event::Start(e)).map_err(xmlw)?;
                }
            }
            Ok(Event::Empty(e)) => {
                let name_bytes = e.name().as_ref().to_vec();
                if name_bytes == b"w:p" {
                    // Párrafo autocerrado <w:p/>: también cuenta para el índice.
                    para_idx += 1;
                    let new_text = map.get(&(para_idx.max(0) as usize)).cloned().unwrap_or_default();
                    if new_text.is_empty() {
                        writer.write_event(Event::Empty(e)).map_err(xmlw)?;
                    } else {
                        let mut ts = BytesStart::new("w:t");
                        ensure_xml_space(&mut ts, true);
                        writer.write_event(Event::Start(BytesStart::new("w:p"))).map_err(xmlw)?;
                        writer.write_event(Event::Start(BytesStart::new("w:r"))).map_err(xmlw)?;
                        writer.write_event(Event::Start(ts)).map_err(xmlw)?;
                        writer.write_event(Event::Text(BytesText::new(&new_text))).map_err(xmlw)?;
                        writer.write_event(Event::End(BytesEnd::new("w:t"))).map_err(xmlw)?;
                        writer.write_event(Event::End(BytesEnd::new("w:r"))).map_err(xmlw)?;
                        writer.write_event(Event::End(BytesEnd::new("w:p"))).map_err(xmlw)?;
                    }
                } else if name_bytes == b"w:t" && in_paragraph && target.is_some() {
                    target_had_t = true;
                    if !target_touched {
                        target_touched = true;
                        let new_text = target.clone().unwrap_or_default();
                        let preserve = needs_preserve(&new_text);
                        let mut start = BytesStart::new("w:t");
                        ensure_xml_space(&mut start, preserve);
                        writer.write_event(Event::Start(start)).map_err(xmlw)?;
                        if !new_text.is_empty() {
                            writer
                                .write_event(Event::Text(BytesText::new(&new_text)))
                                .map_err(xmlw)?;
                        }
                        writer.write_event(Event::End(BytesEnd::new("w:t"))).map_err(xmlw)?;
                    }
                } else {
                    writer.write_event(Event::Empty(e)).map_err(xmlw)?;
                }
            }
            Ok(Event::Text(e)) => {
                if in_text {
                    if let Some(repl) = &replacement {
                        if !repl.is_empty() {
                            writer
                                .write_event(Event::Text(BytesText::new(repl)))
                                .map_err(xmlw)?;
                        }
                    } else {
                        writer.write_event(Event::Text(e)).map_err(xmlw)?;
                    }
                } else {
                    writer.write_event(Event::Text(e)).map_err(xmlw)?;
                }
            }
            Ok(Event::CData(e)) => {
                if in_text && replacement.is_some() {
                    let repl = replacement.clone().unwrap_or_default();
                    if !repl.is_empty() {
                        writer
                            .write_event(Event::Text(BytesText::new(&repl)))
                            .map_err(xmlw)?;
                    }
                } else {
                    writer.write_event(Event::CData(e)).map_err(xmlw)?;
                }
            }
            Ok(Event::End(e)) => {
                let name_bytes = e.name().as_ref().to_vec();
                if name_bytes == b"w:t" {
                    in_text = false;
                    replacement = None;
                    writer.write_event(Event::End(e)).map_err(xmlw)?;
                } else if name_bytes == b"w:p" && in_paragraph {
                    if let Some(t) = &target {
                        if !target_had_t && !t.is_empty() {
                            let mut ts = BytesStart::new("w:t");
                            ensure_xml_space(&mut ts, true);
                            writer.write_event(Event::Start(BytesStart::new("w:r"))).map_err(xmlw)?;
                            writer.write_event(Event::Start(ts)).map_err(xmlw)?;
                            writer.write_event(Event::Text(BytesText::new(t))).map_err(xmlw)?;
                            writer.write_event(Event::End(BytesEnd::new("w:t"))).map_err(xmlw)?;
                            writer.write_event(Event::End(BytesEnd::new("w:r"))).map_err(xmlw)?;
                        }
                    }
                    in_paragraph = false;
                    target = None;
                    target_touched = false;
                    target_had_t = false;
                    in_text = false;
                    replacement = None;
                    writer.write_event(Event::End(e)).map_err(xmlw)?;
                } else {
                    writer.write_event(Event::End(e)).map_err(xmlw)?;
                }
            }
            Ok(Event::Eof) => break,
            Ok(ev) => writer.write_event(ev).map_err(xmlw)?,
            Err(e) => {
                return Err(CvError::Docx(format!(
                    "XML ilegible al reescribir word/document.xml (posición {}): {e}",
                    reader.error_position()
                )))
            }
        }
        buf.clear();
    }
    String::from_utf8(writer.into_inner())
        .map_err(|e| CvError::Docx(format!("el XML resultante no es UTF-8: {e}")))
}

/// Lee `word/document.xml` de un `.docx` en memoria.
pub fn read_document_xml(docx_bytes: &[u8]) -> Result<String, CvError> {
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(docx_bytes))
        .map_err(|e| CvError::Docx(format!("no es un .docx válido: {e}")))?;
    let mut file = archive
        .by_name("word/document.xml")
        .map_err(|_| CvError::Docx("el .docx no contiene word/document.xml".into()))?;
    let mut xml = String::new();
    file.read_to_string(&mut xml)
        .map_err(|e| CvError::Docx(format!("word/document.xml ilegible: {e}")))?;
    Ok(xml)
}

/// Devuelve una copia del `.docx` con `word/document.xml` reemplazado por `xml`.
/// Las demás entradas del zip se copian sin recomprimir ni modificar.
pub fn write_docx_with_xml(original: &[u8], xml: &str) -> Result<Vec<u8>, CvError> {
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(original))
        .map_err(|e| CvError::Docx(format!("no es un .docx válido: {e}")))?;
    let mut out = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let mut found = false;
    for i in 0..archive.len() {
        let file = archive
            .by_index(i)
            .map_err(|e| CvError::Docx(format!("entrada {i} ilegible del zip: {e}")))?;
        let name = file.name().to_string();
        if name == "word/document.xml" {
            found = true;
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            out.start_file(name, opts)?;
            out.write_all(xml.as_bytes())?;
        } else {
            out.raw_copy_file(file)?;
        }
    }
    if !found {
        return Err(CvError::Docx("el .docx no contiene word/document.xml".into()));
    }
    let cursor = out.finish()?;
    Ok(cursor.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_docx(body_xml: &str) -> Vec<u8> {
        let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let opts = zip::write::SimpleFileOptions::default();
        w.start_file("[Content_Types].xml", opts).unwrap();
        w.write_all(br#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#).unwrap();
        w.start_file("_rels/.rels", opts).unwrap();
        w.write_all(br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#).unwrap();
        w.start_file("word/styles.xml", opts).unwrap();
        w.write_all(br#"<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>"#).unwrap();
        w.start_file("word/document.xml", opts).unwrap();
        let xml = format!(
            r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>{body_xml}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440"/></w:sectPr></w:body></w:document>"#
        );
        w.write_all(xml.as_bytes()).unwrap();
        let cur = w.finish().unwrap();
        cur.into_inner()
    }

    fn read_entry(docx: &[u8], name: &str) -> Vec<u8> {
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(docx)).unwrap();
        let mut f = archive.by_name(name).unwrap();
        let mut buf = Vec::new();
        f.read_to_end(&mut buf).unwrap();
        buf
    }

    const SAMPLE_BODY: &str = r#"<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="1F4E79"/></w:rPr><w:t>JUAN PÉREZ</w:t></w:r></w:p><w:p><w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve">Analista </w:t></w:r><w:r><w:t>Programador &amp; Soporte</w:t></w:r></w:p><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Experiencia</w:t></w:r></w:p><w:p><w:r><w:t>Desarrollo de APIs en Rust y Python.</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Celda con texto</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/><w:p><w:r><w:t>Párrafo tras tabla</w:t></w:r></w:p>"#;

    #[test]
    fn extrae_parrafos_con_indices_reales() {
        let paras = extract_paragraphs(SAMPLE_BODY).unwrap();
        assert_eq!(paras.len(), 7);
        assert_eq!(paras[0], "JUAN PÉREZ");
        assert_eq!(paras[1], "Analista Programador & Soporte");
        assert_eq!(paras[2], "Experiencia");
        assert_eq!(paras[3], "Desarrollo de APIs en Rust y Python.");
        assert_eq!(paras[4], "Celda con texto");
        assert_eq!(paras[5], "");
        assert_eq!(paras[6], "Párrafo tras tabla");
    }

    #[test]
    fn reescribe_solo_el_parrafo_objetivo_y_conserva_formato() {
        let docx = make_docx(SAMPLE_BODY);
        let xml = read_document_xml(&docx).unwrap();
        let edits = vec![(1usize, "Analista Programador Senior & Cloud".to_string())];
        let new_xml = rewrite_document_xml(&xml, &edits).unwrap();

        // El párrafo 1 quedó en un solo run (el primero conserva su rPr en cursiva);
        // el segundo run se vació pero el texto nuevo está una sola vez.
        assert!(new_xml.contains("<w:i/>"));
        assert!(new_xml.contains("Analista Programador Senior &amp; Cloud"));
        assert!(!new_xml.contains("Analista </w:t>"));
        assert!(!new_xml.contains("&amp; Soporte"));
        // El resto de los párrafos quedó intacto.
        assert!(new_xml.contains("<w:color w:val=\"1F4E79\"/>"));
        assert!(new_xml.contains("JUAN PÉREZ"));
        assert!(new_xml.contains("Desarrollo de APIs en Rust y Python."));
        assert!(new_xml.contains("Celda con texto"));
        assert!(new_xml.contains("Párrafo tras tabla"));
        assert!(new_xml.contains("<w:pgSz w:w=\"11906\" w:h=\"16838\"/>"));

        let new_docx = write_docx_with_xml(&docx, &new_xml).unwrap();
        // Re-extracción desde el zip resultante.
        let reparsed = read_document_xml(&new_docx).unwrap();
        let paras = extract_paragraphs(&reparsed).unwrap();
        assert_eq!(paras[1], "Analista Programador Senior & Cloud");
        assert_eq!(paras[0], "JUAN PÉREZ");
        assert_eq!(paras.len(), 7);
        // Archivos no tocados byte a byte.
        assert_eq!(read_entry(&new_docx, "word/styles.xml"), read_entry(&docx, "word/styles.xml"));
        assert_eq!(read_entry(&new_docx, "[Content_Types].xml"), read_entry(&docx, "[Content_Types].xml"));
        assert_eq!(read_entry(&new_docx, "_rels/.rels"), read_entry(&docx, "_rels/.rels"));
    }

    #[test]
    fn edita_parrafo_vacio_y_conserva_espacios() {
        let docx = make_docx(SAMPLE_BODY);
        let xml = read_document_xml(&docx).unwrap();
        // Párrafo 5 vacío: se inserta un run nuevo.
        // Párrafo 0 con espacios al borde: se mantiene xml:space="preserve".
        let edits = vec![
            (0usize, "  Juan Pérez  ".to_string()),
            (5usize, "Nuevo texto en párrafo vacío".to_string()),
            (3usize, String::new()),
        ];
        let new_xml = rewrite_document_xml(&xml, &edits).unwrap();
        let paras = extract_paragraphs(&new_xml).unwrap();
        assert_eq!(paras[0], "  Juan Pérez  ");
        assert_eq!(paras[5], "Nuevo texto en párrafo vacío");
        assert_eq!(paras[3], "");
        assert_eq!(paras[6], "Párrafo tras tabla");
        assert!(new_xml.contains("xml:space=\"preserve\""));
    }

    #[test]
    fn indice_fuera_de_rango_no_altera_nada() {
        let docx = make_docx(SAMPLE_BODY);
        let xml = read_document_xml(&docx).unwrap();
        let new_xml = rewrite_document_xml(&xml, &[(99usize, "x".into())]).unwrap();
        let a = extract_paragraphs(&xml).unwrap();
        let b = extract_paragraphs(&new_xml).unwrap();
        assert_eq!(a, b);
    }
}
