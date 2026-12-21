//! Paleta y helpers visuales de la interfaz (tema oscuro con acento teal).

use cl_job_radar_core::{JobStatus, VerifiedModality};
use eframe::egui::{self, Color32, RichText, Ui};

pub const ACCENT: Color32 = Color32::from_rgb(86, 196, 220);
pub const TEXT_MUTED: Color32 = Color32::from_rgb(142, 155, 172);
pub const TEXT_SOFT: Color32 = Color32::from_rgb(198, 208, 220);
pub const SUCCESS: Color32 = Color32::from_rgb(86, 200, 132);
pub const WARNING: Color32 = Color32::from_rgb(234, 184, 78);
pub const DANGER: Color32 = Color32::from_rgb(240, 108, 108);
pub const BG_PANEL: Color32 = Color32::from_rgb(18, 23, 31);
pub const BG_DEEP: Color32 = Color32::from_rgb(12, 16, 22);
pub const BG_FAINT: Color32 = Color32::from_rgb(25, 32, 43);
pub const BG_CARD: Color32 = Color32::from_rgb(24, 31, 42);

pub fn install_style(ctx: &egui::Context) {
    let mut visuals = egui::Visuals::dark();
    visuals.panel_fill = BG_PANEL;
    visuals.window_fill = Color32::from_rgb(23, 29, 39);
    visuals.extreme_bg_color = BG_DEEP;
    visuals.faint_bg_color = BG_FAINT;
    visuals.code_bg_color = BG_DEEP;
    visuals.selection.bg_fill = Color32::from_rgb(38, 110, 132);
    visuals.selection.stroke.color = Color32::from_rgb(205, 238, 247);
    visuals.hyperlink_color = ACCENT;
    visuals.widgets.inactive.bg_fill = Color32::from_rgb(30, 38, 50);
    visuals.widgets.inactive.weak_bg_fill = Color32::from_rgb(26, 33, 44);
    visuals.widgets.hovered.bg_fill = Color32::from_rgb(40, 52, 69);
    visuals.widgets.hovered.weak_bg_fill = Color32::from_rgb(37, 48, 64);
    visuals.widgets.active.bg_fill = Color32::from_rgb(46, 108, 128);
    ctx.set_visuals(visuals);

    let mut style = (*ctx.style()).clone();
    style.spacing.item_spacing = egui::vec2(8.0, 6.0);
    style.spacing.button_padding = egui::vec2(10.0, 5.0);
    style.spacing.interact_size.y = 26.0;
    style.text_styles.insert(egui::TextStyle::Heading, egui::FontId::proportional(21.0));
    style.text_styles.insert(egui::TextStyle::Body, egui::FontId::proportional(14.0));
    style.text_styles.insert(egui::TextStyle::Button, egui::FontId::proportional(13.5));
    style.text_styles.insert(egui::TextStyle::Small, egui::FontId::proportional(11.5));
    style.text_styles.insert(egui::TextStyle::Monospace, egui::FontId::monospace(12.5));
    ctx.set_style(style);
}

pub fn modality_color(m: VerifiedModality) -> Color32 {
    match m {
        VerifiedModality::RealRemote => SUCCESS,
        VerifiedModality::FakeRemote => DANGER,
        VerifiedModality::Hybrid => WARNING,
        VerifiedModality::Onsite => Color32::from_rgb(108, 162, 236),
        VerifiedModality::Unclear => Color32::from_rgb(150, 160, 175),
    }
}

pub fn status_color(s: JobStatus) -> Color32 {
    match s {
        JobStatus::New => TEXT_MUTED,
        JobStatus::Saved => ACCENT,
        JobStatus::Applied => SUCCESS,
        JobStatus::Ignored => Color32::from_rgb(112, 120, 132),
    }
}

pub fn score_color(score: Option<i64>) -> Color32 {
    match score {
        Some(s) if s >= 75 => SUCCESS,
        Some(s) if s >= 50 => WARNING,
        Some(_) => Color32::from_rgb(224, 128, 108),
        None => TEXT_MUTED,
    }
}

fn lighten(c: Color32, amount: f32) -> Color32 {
    let mix = |v: u8| -> u8 { (v as f32 + (255.0 - v as f32) * amount).round().clamp(0.0, 255.0) as u8 };
    Color32::from_rgb(mix(c.r()), mix(c.g()), mix(c.b()))
}

/// Dibuja una insignia (pill) coloreada y devuelve su respuesta.
pub fn badge(ui: &mut Ui, text: &str, color: Color32) -> egui::Response {
    let font = egui::FontId::proportional(11.5);
    let text_color = lighten(color, 0.35);
    let galley = ui
        .painter()
        .layout_no_wrap(text.to_string(), font, text_color);
    let pad = egui::vec2(7.0, 3.0);
    let size = galley.size() + pad * 2.0;
    let (rect, response) = ui.allocate_exact_size(size, egui::Sense::hover());
    if ui.is_rect_visible(rect) {
        let painter = ui.painter().clone();
        let bg = Color32::from_rgba_unmultiplied(color.r(), color.g(), color.b(), 42);
        painter.rect_filled(rect, egui::CornerRadius::same(4), bg);
        painter.galley(rect.min + pad, galley, text_color);
    }
    response
}

pub fn modality_badge(ui: &mut Ui, m: VerifiedModality) -> egui::Response {
    badge(ui, m.badge(), modality_color(m))
}

pub fn status_badge(ui: &mut Ui, s: JobStatus) -> egui::Response {
    badge(ui, s.label(), status_color(s))
}

/// Título de sección en mayúsculas pequeñas.
pub fn section_title(ui: &mut Ui, text: &str) {
    ui.add_space(2.0);
    ui.label(
        RichText::new(text.to_uppercase())
            .size(11.0)
            .strong()
            .color(TEXT_MUTED),
    );
}
