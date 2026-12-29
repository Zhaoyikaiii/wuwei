use reader_rune_view::{Fit, PdfView, PdfViewTheme, RETURN, reader_core};
use rune::{App, AppHandle, AppSpec, Color, Cx, El, Tx, el};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_name = pdfHeading)]
    fn heading(title: &str, depth: usize, page: Option<usize>, top: Option<f32>) -> JsValue;
    #[wasm_bindgen(js_name = pdfThumbnail)]
    fn thumbnail_image(width: u32, height: u32, rgba: &[u8]) -> JsValue;
    #[wasm_bindgen(js_name = pdfPageMatches)]
    fn page_matches(ranges: &[u32], before: &str, matched: &str, after: &str) -> JsValue;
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
        back: bool,
        forward: bool,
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
    fn report_area(rect: &[f32], text: &str);
}

// A worker can extract text without mounting a viewport or allocating tiles.
#[wasm_bindgen]
pub struct PdfTextIndex(reader_core::Document);

#[wasm_bindgen]
impl PdfTextIndex {
    #[wasm_bindgen(constructor)]
    pub fn new(bytes: Vec<u8>, fonts: &[u8], cmaps: &[u8]) -> Result<PdfTextIndex, JsError> {
        if !reader_core::install_web_standard_fonts(fonts) || !reader_core::install_web_cmaps(cmaps)
        {
            return Err(JsError::new("Invalid PDF fonts"));
        }
        reader_core::Document::from_bytes(bytes, None)
            .map(Self)
            .map_err(|e| JsError::new(&e.to_string()))
    }

    pub fn count(&self) -> usize {
        self.0.page_count()
    }

    pub fn text(&self, page: usize) -> Result<String, JsError> {
        if page == 0 || page > self.count() {
            return Err(JsError::new("Invalid PDF page"));
        }
        let text = self
            .0
            .text_page(page - 1)
            .map_err(|e| JsError::new(&e.to_string()))?;
        Ok(text.text_range(0..text.chars.len()))
    }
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
    found: Vec<(usize, reader_core::Rect)>,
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
    // An area citation identifies the box itself, even for an illustration with no glyphs.
    if let &[x0, y0, x1, y1] = hint {
        let size = doc.page_size(first).ok()?;
        return (first == last
            && x0 >= 0.
            && y0 >= 0.
            && x0 < x1
            && y0 < y1
            && x1 <= size.w + 0.1
            && y1 <= size.h + 0.1)
            .then(|| vec![(first, reader_core::Rect::new(x0, y0, x1, y1))]);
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
        pdf.can_back(),
        pdf.can_forward(),
    );
    let body = rune::col().w_full().h_full().child(
        reader_rune_view::view(state, |s| &s.pdf, |s| &mut s.pdf)
            .reduced_motion(cx.is_reduced_motion())
            .build(),
    );
    if state.lines.is_empty()
        && state.links.is_empty()
        && state.preview.is_empty()
        && state.found.is_empty()
    {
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
        .chain(&state.found)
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
        bytes: Vec<u8>,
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
        let document = reader_core::Document::from_bytes(bytes, None)
            .map_err(|e| JsError::new(&e.to_string()))?;
        pdf.set_document(document);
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
            pdf.view_mut().nav.history = Default::default();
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
        // A reader can mount while the host canvas is capturing a drag. Taking
        // focus here blurs the parent window and cancels the gesture.
        let app = App::new(spec).preserve_host_focus(true).with_state(State {
            pdf,
            lines: Vec::new(),
            links: Vec::new(),
            preview: Vec::new(),
            found: Vec::new(),
        });
        let handle = app.handle();
        app.try_run().map_err(|e| JsError::new(&e))?;
        Ok(Reader(handle, document))
    }

    // Change only the surround and page shadow. Keep document colors and tiles intact.
    pub fn set_appearance(&self, dark: bool) {
        self.0.update(move |s, _| {
            s.pdf.set_theme(PdfViewTheme::for_appearance(dark));
        });
    }

    pub fn outline(&self) -> Vec<JsValue> {
        let items = self.1.outline();
        let mut flat = Vec::new();
        reader_core::outline::OutlineItem::walk(&items, &mut flat, 0);
        flat.into_iter()
            .map(|(depth, item)| {
                let page = item
                    .page
                    .filter(|&p| p < self.1.page_count())
                    .map(|p| p + 1);
                heading(&item.title, depth, page, item.top)
            })
            .collect()
    }

    // Keep one snippet per page and glyph ranges for stepping between matches.
    pub fn find_page(&self, page: usize, query: &str) -> Result<JsValue, JsError> {
        if page == 0 || page > self.1.page_count() {
            return Err(JsError::new("Invalid PDF page"));
        }
        let text = self
            .1
            .text_page(page - 1)
            .map_err(|e| JsError::new(&e.to_string()))?;
        let hits = text.find(query, Default::default());
        let Some(first) = hits.first() else {
            return Ok(JsValue::UNDEFINED);
        };
        let ranges: Vec<u32> = hits
            .iter()
            .flat_map(|h| [h.start as u32, h.end as u32])
            .collect();
        Ok(page_matches(
            &ranges,
            &text.text_range(first.start.saturating_sub(32)..first.start),
            &text.text_range(first.start..first.end),
            &text.text_range(first.end..first.end + 56),
        ))
    }

    pub fn show_match(&self, page: usize, start: usize, end: usize) -> Result<(), JsError> {
        if page == 0 {
            self.0.update(|s, _| s.found.clear());
            return Ok(());
        }
        let index = page - 1;
        let text = self
            .1
            .text_page(index)
            .map_err(|e| JsError::new(&e.to_string()))?;
        let rects = text.range_rects(start..end);
        self.0.update(move |s, _| {
            let top = rects
                .first()
                .map(|r| (r.y0 - s.pdf.viewport()[1] * 0.25 / s.pdf.zoom()).max(0.));
            s.pdf.go_to_page_top(index, top);
            s.found = rects.into_iter().map(|r| (index, r)).collect();
        });
        Ok(())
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

    pub fn history(&self, forward: bool) {
        self.0.update(move |s, _| {
            if forward {
                s.pdf.forward();
            } else {
                s.pdf.back();
            }
        });
    }

    pub fn thumbnail(&self, page: usize) -> Result<JsValue, JsError> {
        if page == 0 || page > self.1.page_count() {
            return Err(JsError::new("Invalid PDF page"));
        }
        let size = self
            .1
            .page_size(page - 1)
            .map_err(|e| JsError::new(&e.to_string()))?;
        let scale = 240. / size.w.max(size.h).max(1.);
        let bitmap = self
            .1
            .render(
                &reader_core::RenderRequest::page(page - 1, scale),
                &reader_core::CancelToken::new(),
            )
            .map_err(|e| JsError::new(&e.to_string()))?;
        Ok(thumbnail_image(bitmap.width, bitmap.height, &bitmap.data))
    }

    pub fn page_box(&self, page: usize) -> Result<Vec<f32>, JsError> {
        if page == 0 || page > self.1.page_count() {
            return Err(JsError::new("Invalid PDF page"));
        }
        let size = self
            .1
            .page_size(page - 1)
            .map_err(|e| JsError::new(&e.to_string()))?;
        Ok(vec![0., 0., size.w, size.h])
    }

    // Local recognizers return line boxes. Estimate word positions within a line
    // by character count, letting Darkline do selection and hit testing as usual.
    pub fn set_ocr(&self, page: usize, texts: Vec<String>, boxes: &[f32]) -> Result<(), JsError> {
        use reader_core::{OcrLine, OcrPage, OcrWord, Quad, Rect};
        let size = self.page_box(page)?;
        if boxes.len() != texts.len() * 4 {
            return Err(JsError::new("Invalid OCR line boxes"));
        }
        let mut ocr = OcrPage {
            engine: "local".into(),
            ..Default::default()
        };
        for (text, b) in texts.iter().zip(boxes.chunks_exact(4)) {
            let mut line = OcrLine::default();
            let chars = text.chars().count().max(1) as f32;
            let x = |n: usize| size[2] * (b[0] + (b[2] - b[0]) * n as f32 / chars);
            let mut start = 0;
            let mut word = String::new();
            for (i, c) in text.chars().chain(std::iter::once(' ')).enumerate() {
                if !c.is_whitespace() {
                    word.push(c);
                    continue;
                }
                if !word.is_empty() {
                    let rect = Rect::new(x(start), b[1] * size[3], x(i), b[3] * size[3]);
                    line.words.push(OcrWord {
                        text: std::mem::take(&mut word),
                        quad: Quad::from_rect(rect),
                        confidence: 1.,
                    });
                }
                start = i + 1;
            }
            ocr.lines.push(line);
        }
        self.1
            .set_ocr(page - 1, ocr)
            .map_err(|e| JsError::new(&e.to_string()))
    }

    // Render in page space, independently of the viewport, zoom and reader overlays.
    pub fn crop(&self, page: usize, rect: &[f32]) -> Result<JsValue, JsError> {
        if page == 0 || page > self.1.page_count() {
            return Err(JsError::new("Invalid PDF page"));
        }
        let size = self
            .1
            .page_size(page - 1)
            .map_err(|e| JsError::new(&e.to_string()))?;
        let (x0, y0, x1, y1) = match rect {
            [] => (0., 0., size.w, size.h),
            &[a, b, c, d] => (a, b, c.min(size.w), d.min(size.h)),
            _ => return Err(JsError::new("Invalid PDF region")),
        };
        let side = (x1 - x0).max(y1 - y0);
        if !(x0 >= 0. && y0 >= 0. && x1 > x0 && y1 > y0 && side.is_finite()) {
            return Err(JsError::new("Empty PDF region"));
        }
        let scale = (2048. / side).min(3.);
        let x = (x0 * scale).floor() as u32;
        let y = (y0 * scale).floor() as u32;
        let w = ((x1 * scale).ceil() as u32).saturating_sub(x);
        let h = ((y1 * scale).ceil() as u32).saturating_sub(y);
        if w == 0 || h == 0 || w > 2050 || h > 2050 {
            return Err(JsError::new("Invalid PDF region"));
        }
        let region = reader_core::PixelRect::new(x, y, w, h);
        let request = reader_core::RenderRequest::page(page - 1, scale).region(region);
        let bitmap = self
            .1
            .render(&request, &reader_core::CancelToken::new())
            .map_err(|e| JsError::new(&e.to_string()))?;
        Ok(thumbnail_image(bitmap.width, bitmap.height, &bitmap.data))
    }

    // Boundaries are PDF page coordinates, including when two headings share a page.
    pub fn section_text(&self, page: usize, top: f32, bottom: f32) -> Result<String, JsError> {
        if page == 0 || page > self.1.page_count() {
            return Err(JsError::new("Invalid PDF page"));
        }
        let text = self
            .1
            .text_page(page - 1)
            .map_err(|e| JsError::new(&e.to_string()))?;
        let inside = |line: &reader_core::TextLine| (top..bottom).contains(&line.bbox.center().y);
        let mut chunks = Vec::new();
        for lines in text.lines.chunk_by(|a, b| inside(a) == inside(b)) {
            if inside(&lines[0]) {
                chunks.push(text.text_range(lines[0].chars.start..lines.last().unwrap().chars.end));
            }
        }
        Ok(chunks.join("\n"))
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
                let mut text = String::new();
                if let Ok(tp) = doc.text_page(page) {
                    for line in &tp.lines {
                        let chars: String = tp.chars[line.chars.clone()]
                            .iter()
                            .filter(|c| rect.contains(c.quad.bbox().center()))
                            .map(|c| c.c)
                            .collect();
                        if !chars.trim().is_empty() {
                            text.push_str(chars.trim());
                            text.push('\n');
                        }
                    }
                }
                report_area(
                    &[(page + 1) as f32, rect.x0, rect.y0, rect.x1, rect.y1],
                    text.trim(),
                );
                return;
            }
            report_area(&[], "");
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
            // One entry per visible citation: index, first/last page, point or area.
            for (text, data) in texts.iter().zip(positions.as_chunks::<7>().0) {
                let hint = if data[3].is_nan() {
                    &[][..]
                } else if data[5].is_nan() {
                    &data[3..5]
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
