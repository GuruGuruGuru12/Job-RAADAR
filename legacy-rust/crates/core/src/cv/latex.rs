//! Utilidades para CV en LaTeX (`.tex`): separar preámbulo/cuerpo y validar que el
//! cuerpo propuesto por la IA no altere el preámbulo ni los entornos del documento.

use super::CvError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LatexParts {
    /// Todo lo que va hasta `\begin{document}` inclusive.
    pub preamble: String,
    /// Contenido entre `\begin{document}` y `\end{document}`.
    pub body: String,
    /// Desde `\end{document}` hasta el final (incluye posibles comentarios).
    pub suffix: String,
}

const BEGIN_DOC: &str = "\\begin{document}";
const END_DOC: &str = "\\end{document}";

/// Separa un fuente LaTeX en preámbulo, cuerpo y sufijo.
pub fn split_latex(src: &str) -> Result<LatexParts, CvError> {
    let Some(start) = src.find(BEGIN_DOC) else {
        return Err(CvError::Latex(
            "no se encontró \\begin{document} en el archivo .tex".into(),
        ));
    };
    let body_start = start + BEGIN_DOC.len();
    let Some(rel_end) = src[body_start..].rfind(END_DOC) else {
        return Err(CvError::Latex(
            "no se encontró \\end{document} en el archivo .tex".into(),
        ));
    };
    let body_end = body_start + rel_end;
    Ok(LatexParts {
        preamble: src[..body_start].to_string(),
        body: src[body_start..body_end].to_string(),
        suffix: src[body_end..].to_string(),
    })
}

/// El cuerpo propuesto no puede tocar el preámbulo ni cerrar/abrir el documento.
pub fn sanitize_body(body: &str) -> Result<(), CvError> {
    let lower = body.to_ascii_lowercase();
    let forbidden = [
        "\\documentclass",
        "\\usepackage",
        "\\begin{document}",
        "\\end{document}",
        "\\input{",
        "\\include{",
        "\\write18",
        "\\openout",
        "\\openin",
    ];
    for token in forbidden {
        if lower.contains(token) {
            return Err(CvError::Latex(format!(
                "el cuerpo propuesto contiene una instrucción no permitida ({token})"
            )));
        }
    }
    Ok(())
}

/// Escapa caracteres especiales de LaTeX en texto plano (para el modo mock / notas).
pub fn escape_latex(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 16);
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("\\&"),
            '%' => out.push_str("\\%"),
            '$' => out.push_str("\\$"),
            '#' => out.push_str("\\#"),
            '_' => out.push_str("\\_"),
            '{' => out.push_str("\\{"),
            '}' => out.push_str("\\}"),
            '~' => out.push_str("\\textasciitilde{}"),
            '^' => out.push_str("\\textasciicircum{}"),
            '\\' => out.push_str("\\textbackslash{}"),
            '«' | '»' => out.push('"'),
            '–' | '—' => out.push('-'),
            '…' => out.push_str("..."),
            other => out.push(other),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn separa_y_recompone_identico() {
        let src = "% comentario\n\\documentclass[11pt]{article}\n\\usepackage[margin=2cm]{geometry}\n\\begin{document}\n\\section{Perfil}\nHola \\textbf{mundo}.\n\\end{document}\n% fin\n";
        let parts = split_latex(src).unwrap();
        assert!(parts.preamble.starts_with("% comentario"));
        assert!(parts.preamble.ends_with("\\begin{document}"));
        assert!(parts.body.contains("\\section{Perfil}"));
        assert!(parts.suffix.starts_with("\\end{document}"));
        assert_eq!(format!("{}{}{}", parts.preamble, parts.body, parts.suffix), src);
    }

    #[test]
    fn sin_begin_o_end_falla() {
        assert!(split_latex("hola").is_err());
        assert!(split_latex("\\begin{document} hola").is_err());
    }

    #[test]
    fn cuerpo_no_puede_tocar_preambulo() {
        assert!(sanitize_body("\\section{Perfil}\nTexto").is_ok());
        assert!(sanitize_body("\\usepackage{evil}\nTexto").is_err());
        assert!(sanitize_body("Texto\n\\end{document}\n\\documentclass{x}").is_err());
        assert!(sanitize_body("\\input{secreto}").is_err());
    }

    #[test]
    fn escapa_especiales() {
        assert_eq!(escape_latex("Rust & Python 100%"), "Rust \\& Python 100\\%");
    }
}
