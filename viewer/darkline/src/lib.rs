use reader_rune_view::{Fit, PdfView, RETURN, reader_core};
use rune::{App, AppHandle, AppSpec, Color, Cx, El, Tx, el};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_name = reportPdfView)]
    fn report(
        page: usize,
        count: usize,
        zoom: f32,
        selected: bool,
        first: usize,
        last: usize,
        fit_width: bool,
        left: f32,
        top: f32,
    );
    #[wasm_bindgen(js_name = reportPdfSelection)]
    fn selection(text: &str, lines: &[f32], action: u8, context: &str, error: &str);
    #[wasm_bindgen(js_name = reportPdfExcerpt)]
    fn report_excerpt(found: bool);
    #[wasm_bindgen(js_name = openPdfLinks)]
    fn open_links(indices: &[u32], mark: Option<usize>);
    #[wasm_bindgen(js_name = editPdfMark)]
    fn edit_mark(index: usize);
    #[wasm_bindgen(js_name = reportPdfArea)]
    fn report_area(rect: &[f32], text: &str, width: u32, height: u32, pixels: &[u8]);
}

struct Line {
    index: usize,
    page: usize,
    rect: reader_core::Rect,
    color: Color,
}

#[derive(Default)]
struct State {
    pdf: PdfView,
    lines: Vec<Line>,
    links: Vec<Line>,
    preview: Vec<(usize, reader_core::Rect)>,
}

fn selected(pdf: &PdfView) -> bool {
    pdf.selection().is_some_and(|s| !s.is_empty())
}

// As in Darkline's desktop markup tool, a selection has a separate rectangle
// for every line, in unscaled page coordinates. Extract only on explicit save.
fn capture(pdf: &PdfView) -> reader_core::Result<(String, Vec<f32>, String)> {
    let mut lines = Vec::new();
    let mut text = String::new();
    let mut prefix = String::new();
    let mut suffix = String::new();
    if let (Some(doc), Some(sel)) = (pdf.document(), pdf.selection()) {
        let (start, end) = sel.range();
        for page in start.page..=end.page.min(doc.page_count() - 1) {
            let tp = doc.text_page(page)?;
            if let Some(range) = sel.page_range(page, tp.chars.len()) {
                if page == start.page {
                    prefix = tp.text_range(range.start.saturating_sub(120)..range.start);
                }
                if page == end.page {
                    suffix = tp.text_range(range.end..(range.end + 120).min(tp.chars.len()));
                }
                if !text.is_empty() {
                    text.push('\n');
                }
                text.push_str(&tp.text_range(range.clone()));
                for r in tp.range_rects(range) {
                    if r.width() > 0.5 && r.height() > 0.0 {
                        lines.extend([(page + 1) as f32, r.x0, r.y0, r.x1, r.y1]);
                    }
                }
            }
        }
    }
    Ok((text, lines, format!("{prefix} […] {suffix}")))
}

// Mirror TextPage::text_range's line joins while retaining PDF glyph indices.
// Match the entire excerpt before mapping the selected words within it.
fn locate_excerpt(
    doc: &reader_core::Document,
    first: usize,
    last: usize,
    text: &str,
    selected: std::ops::Range<usize>,
    hint: &[f32],
) -> Option<Vec<(usize, reader_core::Rect)>> {
    // Bound synchronous text extraction from a user-editable link.
    if last >= doc.page_count() || last < first || last - first >= 8 {
        return None;
    }
    let mut glyphs = Vec::new();
    let mut pages = Vec::new();
    let mut content = String::new();
    for page in first..=last {
        let tp = doc.text_page(page).ok()?;
        for line in &tp.lines {
            for i in line.chars.clone() {
                let c = tp.chars[i].c;
                if c.is_whitespace() || (line.hyphenated && i + 1 == line.chars.end && c == '-') {
                    continue;
                }
                content.push(c);
                glyphs.push((page, i));
            }
        }
        pages.push(tp);
    }
    let offset = content.find(text)?;
    // Also check overlapping repeats. Old links have no position hint.
    let start = if content[offset + text.chars().next()?.len_utf8()..].contains(text) {
        let [x, y] = hint else { return None };
        content
            .char_indices()
            .zip(&glyphs)
            .position(|((byte, _), &(page, i))| {
                if page != first {
                    return false;
                }
                let r = pages[0].chars[i].quad.bbox();
                (r.x0 - x).abs() < 2. && (r.y0 - y).abs() < 2. && content[byte..].starts_with(text)
            })?
    } else {
        content[..offset].chars().count()
    };
    let mut rects = Vec::new();
    let end = start + selected.end.min(text.chars().count());
    for part in glyphs
        .get(start + selected.start..end)?
        .chunk_by(|a, b| a.0 == b.0)
    {
        let page = part[0].0;
        let range = part[0].1..part.last()?.1 + 1;
        rects.extend(
            pages[page - first]
                .range_rects(range)
                .into_iter()
                .map(|r| (page, r)),
        );
    }
    Some(rects)
}

fn render(state: &State, cx: &mut Cx<State>) -> El {
    let pdf = &state.pdf;
    let v = pdf.view();
    let l = pdf.layout();
    let visible = l.range(
        v.scroll[1] - 1.,
        v.scroll[1] + pdf.viewport()[1] / v.pinch.min(1.) + 1.,
    );
    let page = pdf.current_page();
    report(
        page + 1,
        pdf.page_count(),
        pdf.zoom(),
        selected(pdf),
        visible.start + 1,
        visible.end,
        pdf.fit() == Fit::Width,
        v.scroll[0] / l.zoom,
        (v.scroll[1] - l.page_rect(page).y0) / l.zoom,
    );
    let body = rune::col().w_full().h_full().child(
        reader_rune_view::view(state, |s| &s.pdf, |s| &mut s.pdf)
            .reduced_motion(cx.is_reduced_motion())
            .build(),
    );
    if state.lines.is_empty() && state.links.is_empty() && state.preview.is_empty() {
        return body;
    }
    // Share PdfView's live transforms, including its floating origin on long books.
    let mut layer = el()
        .key("marks")
        .absolute(0., 0.)
        .origin(0., 0.)
        .size(l.width, (l.height - v.origin_y).max(1.))
        .live_offset(v.offset.smooth(RETURN))
        .live_scale(&v.scale);
    let marks = state
        .lines
        .iter()
        .map(|line| (line.page, &line.rect, line.color));
    // Use a thin underline for backlinks so a saved highlight remains readable.
    for line in state
        .links
        .iter()
        .filter(|line| visible.contains(&line.page))
    {
        let page = l.page_rect(line.page);
        let r = &line.rect;
        layer = layer.child(
            el().absolute(
                page.x0 + r.x0 * l.zoom,
                page.y0 - v.origin_y + r.y1 * l.zoom - 1.,
            )
            .size(r.width() * l.zoom, 2.)
            .fill(line.color)
            .radius(1.),
        );
    }
    let preview = state
        .preview
        .iter()
        .map(|(page, rect)| (*page, rect, Color::srgb(0xffbf00).alpha(0.54)));
    for (index, r, color) in marks.chain(preview).filter(|(p, _, _)| visible.contains(p)) {
        let page = l.page_rect(index);
        layer = layer.child(
            el().absolute(
                page.x0 + r.x0 * l.zoom,
                page.y0 - v.origin_y + r.y0 * l.zoom,
            )
            .size(r.width() * l.zoom, r.height() * l.zoom)
            .fill(color)
            .radius(1.5),
        );
    }
    body.child(layer)
}

#[wasm_bindgen]
pub struct Reader(AppHandle<State>, reader_core::Document);

#[wasm_bindgen]
impl Reader {
    #[wasm_bindgen(constructor)]
    pub fn new(
        bytes: &[u8],
        fonts: &[u8],
        cmaps: &[u8],
        page: usize,
        width: f32,
        height: f32,
        zoom: Option<f32>,
        left: Option<f32>,
        top: Option<f32>,
    ) -> Result<Reader, JsError> {
        if !reader_core::install_web_standard_fonts(fonts) || !reader_core::install_web_cmaps(cmaps)
        {
            return Err(JsError::new("Darkline font data is invalid"));
        }
        let mut pdf = PdfView::new();
        pdf.set_bounds([0.0, 0.0, width, height]);
        pdf.set_fit(Fit::Width);
        pdf.open_bytes(bytes, None)
            .map_err(|e| JsError::new(&e.to_string()))?;
        if pdf.page_count() == 0 {
            return Err(JsError::new("PDF has no pages"));
        }
        if let Some(scale) = zoom {
            pdf.set_zoom(scale);
        }
        // Restore in page units after layout, even if fit-to-width now uses a different scale.
        let index = page.saturating_sub(1).min(pdf.page_count() - 1);
        if let (Some(x), Some(y)) = (left, top) {
            let scale = pdf.zoom();
            let origin = pdf.layout().page_rect(index).y0;
            pdf.scroll_to([x * scale, origin + y * scale]);
        } else {
            pdf.go_to_page(index);
        }
        let document = pdf.document().unwrap().clone();
        let spec = AppSpec {
            setup: Some(|s: &mut State, waker| s.pdf.setup(waker)),
            poll: Some(|s, _, tx: &mut Tx| {
                let p = &mut s.pdf;
                let changed = p.poll(tx);
                // The host reads page and zoom together from the final layout.
                p.take_events();
                changed
            }),
            ..AppSpec::new("Darkline", (width, height), State::default, render)
        };
        let app = App::new(spec).with_state(State {
            pdf,
            lines: Vec::new(),
            links: Vec::new(),
            preview: Vec::new(),
        });
        let handle = app.handle();
        app.try_run().map_err(|e| JsError::new(&e))?;
        Ok(Reader(handle, document))
    }

    // The palette reads one page at a time and yields between batches. Reuse
    // the reader's open document without changing selection or scroll state.
    pub fn page_text(&self, page: usize) -> Result<String, JsError> {
        if page == 0 || page > self.1.page_count() {
            return Err(JsError::new("Invalid PDF page"));
        }
        let text = self
            .1
            .text_page(page - 1)
            .map_err(|e| JsError::new(&e.to_string()))?;
        Ok(text.text_range(0..text.chars.len()))
    }

    pub fn jump(&self, page: usize, top: Option<f32>) {
        self.0
            .update(move |s, _| s.pdf.go_to_page_top(page.saturating_sub(1), top));
    }

    pub fn capture(&self, action: u8) {
        self.0.update(move |s, _| match capture(&s.pdf) {
            Ok((text, lines, context)) => selection(text.trim(), &lines, action, &context, ""),
            Err(e) => selection("", &[], action, "", &e.to_string()),
        });
    }

    pub fn preview_excerpt(
        &self,
        page: usize,
        last: usize,
        text: String,
        start: usize,
        end: usize,
        hint: &[f32],
    ) {
        let hint = hint.to_vec();
        self.0.update(move |s, _| {
            s.preview.clear();
            if text.is_empty() {
                return;
            }
            if let Some(doc) = s.pdf.document()
                && page > 0
                && last > 0
                && let Some(rects) =
                    locate_excerpt(doc, page - 1, last - 1, &text, start..end, &hint)
                && let Some(&(p, r)) = rects.first()
            {
                let layout = s.pdf.layout();
                let y = layout.page_rect(p).y0 + r.y0 * layout.zoom - s.pdf.view().scroll[1];
                let height = s.pdf.viewport()[1];
                if y < 0. || y + r.height() * layout.zoom > height {
                    s.pdf
                        .go_to_page_top(p, Some((r.y0 - height * 0.28 / layout.zoom).max(0.)));
                }
                s.preview = rects;
            }
            report_excerpt(!s.preview.is_empty());
        });
    }

    pub fn search_quote(&self, text: String) {
        self.0.update(move |s, _| {
            if text.is_empty() {
                s.pdf.clear_search()
            } else {
                s.pdf.search(text)
            }
        });
    }

    pub fn next_match(&self) {
        self.0.update(|s, _| s.pdf.next_match());
    }

    pub fn area(&self, x: f32, y: f32, end_x: f32, end_y: f32) {
        self.0.update(move |s, _| {
            let v = s.pdf.view();
            let region = match (v.hit_page(x, y), v.hit_page(end_x, end_y)) {
                (Some((page, a)), Some((other, b))) if page == other => Some((
                    page,
                    reader_core::Rect::new(a.x.min(b.x), a.y.min(b.y), a.x.max(b.x), a.y.max(b.y)),
                )),
                _ => None,
            };
            if let Some((page, rect)) = region
                && rect.width() > 1.
                && rect.height() > 1.
                && let Some(doc) = s.pdf.document()
            {
                let scale = (1800.0 / rect.width().max(rect.height())).min(3.0);
                let mut req = reader_core::RenderRequest::page(page, scale);
                req.region = Some(reader_core::PixelRect::new(
                    (rect.x0 * scale) as u32,
                    (rect.y0 * scale) as u32,
                    (rect.width() * scale).ceil() as u32,
                    (rect.height() * scale).ceil() as u32,
                ));
                if let Ok(bitmap) = doc.render(&req, &reader_core::CancelToken::new()) {
                    let mut text = String::new();
                    if let Ok(tp) = doc.text_page(page) {
                        for c in &tp.chars {
                            if rect.contains(c.quad.bbox().center()) {
                                text.push(c.c)
                            } else if c.c.is_whitespace() && !text.ends_with(char::is_whitespace) {
                                text.push(' ')
                            }
                        }
                    }
                    report_area(
                        &[(page + 1) as f32, rect.x0, rect.y0, rect.x1, rect.y1],
                        text.trim(),
                        bitmap.width,
                        bitmap.height,
                        &bitmap.data,
                    );
                    return;
                }
            }
            report_area(&[], "", 0, 0, &[]);
        });
    }

    pub fn clear_selection(&self) {
        self.0.update(|s, _| s.pdf.clear_selection());
    }

    pub fn set_marks(&self, data: &[f32]) {
        // packPdfMarks sends [index, color + emphasis bit, page, x0, y0, x1, y1].
        let colors = [0xffda33, 0xf29e32, 0x52c68a, 0x62afff];
        let lines = data
            .as_chunks::<7>()
            .0
            .iter()
            .map(|a| Line {
                index: a[0] as usize,
                color: Color::srgb(colors[a[1] as usize & 3]).alpha(if a[1] >= 4. {
                    0.7
                } else {
                    0.38
                }),
                page: a[2] as usize - 1,
                rect: reader_core::Rect::new(a[3], a[4], a[5], a[6]),
            })
            .collect();
        self.0.update(move |s, _| s.lines = lines);
    }

    pub fn set_links(&self, texts: Vec<String>, positions: &[f32]) {
        let positions = positions.to_vec();
        self.0.update(move |s, _| {
            s.links.clear();
            let Some(doc) = s.pdf.document() else { return };
            // One entry per visible citation: result index, first/last page, optional xy.
            for (text, data) in texts.iter().zip(positions.as_chunks::<5>().0) {
                let hint = if data[3].is_nan() {
                    &[][..]
                } else {
                    &data[3..]
                };
                if let Some(rects) = locate_excerpt(
                    doc,
                    data[1] as usize - 1,
                    data[2] as usize - 1,
                    text,
                    0..text.chars().count(),
                    hint,
                ) {
                    s.links.extend(rects.into_iter().map(|(page, rect)| Line {
                        page,
                        rect,
                        index: data[0] as usize,
                        color: Color::srgb(0x14877c).alpha(0.92),
                    }));
                }
            }
        });
    }

    pub fn hit(&self, x: f32, y: f32) {
        self.0.update(move |s, _| {
            if selected(&s.pdf) {
                return;
            }
            let Some((page, point)) = s.pdf.view().hit_page(x, y) else {
                return;
            };
            let hit = |line: &&Line| line.page == page && line.rect.contains(point);
            let mark = s.lines.iter().rev().find(hit).map(|line| line.index);
            let mut indices: Vec<_> = s.links.iter().filter(hit).map(|l| l.index as u32).collect();
            indices.dedup();
            if !indices.is_empty() {
                open_links(&indices, mark)
            } else if let Some(index) = mark {
                edit_mark(index)
            }
        });
    }

    pub fn zoom(&self, direction: i32) {
        self.0.update(move |s, _| match direction {
            1 => s.pdf.zoom_in(),
            -1 => s.pdf.zoom_out(),
            _ => s.pdf.set_fit(Fit::Width),
        });
    }
}

impl Drop for Reader {
    fn drop(&mut self) {
        self.0.quit();
    }
}
