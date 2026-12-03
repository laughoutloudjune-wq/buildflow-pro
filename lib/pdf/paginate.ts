/**
 * Explicit A4 pagination for the server-rendered print documents.
 *
 * Why this exists: a long document used to be one tall `.page` box that
 * Chromium's print engine cut into sheets on its own. Inside that box (a
 * column flexbox) Chromium does not reliably honour `break-inside: avoid`, so
 * on the deployed browser a box that didn't fit was painted straight across
 * the page edge - the totals card of a 16-row PO came out sliced in half,
 * running into the page-number footer (reproduced with the exact Chromium
 * build Vercel uses, @sparticuz/chromium 149).
 *
 * So the document now lays out its own sheets, the same way a paper form
 * does: a small script (below) runs inside the headless browser before
 * anything is printed, measures the real rendered height of every piece, and
 * builds one fixed-size A4 `.sheet` per page:
 *
 *   - every sheet repeats the full document header (`[data-pg-top]`),
 *   - a table continues on the next sheet with its header row repeated,
 *   - a row or box is never split, and nothing is ever cut off: a block
 *     that doesn't fit moves whole to the next sheet,
 *   - each sheet carries its own "หน้า x / y" in the document's own font.
 *
 * Because the sheets are ordinary fixed-size boxes, the PDF and the PNG
 * preview are the same pages, and printing the PDF from any browser gives
 * exactly those pages - nothing depends on the print engine's fragmentation.
 *
 * Markup contract (see buildPurchaseOrderHtml for the real thing):
 *
 *   <html data-paginate>
 *     <div class="sheet" data-pg-source>
 *       <div class="page">                       the document's padded page box
 *         <div data-pg-top>...</div>             repeated on every sheet
 *         <div data-pg-flow>                     everything after it, in order:
 *           <div data-pg-container data-pg-grow>  a table that may continue
 *             <table>                              across sheets; [data-pg-grow]
 *               <thead>...</thead>                 fills the sheet's spare height
 *               <tbody data-pg-units>
 *                 <tr>...</tr>                     each child of [data-pg-units]
 *               </tbody>                           is one unbreakable unit
 *             </table>
 *           </div>
 *           <div data-pg-keep-with-prev>...</div>  never starts a sheet alone
 *           <div>...</div>                         any other block: unbreakable
 *         </div>
 *       </div>
 *       <div class="sheet-footer">หน้า <span data-pg-no></span> / <span data-pg-total></span></div>
 *     </div>
 *
 * Only for a unit or block taller than a whole sheet (which no real document
 * has today) a `[data-pg-split]` element may be divided between the children
 * of its `[data-pg-lines]` element; `[data-pg-first]` parts appear on the
 * first piece only and `[data-pg-cont-only]` parts on the continuations only.
 *
 * If the script ever fails, the document is left as one continuous page and
 * renderPrintable falls back to the previous print path, so a document can
 * always be printed.
 */

/** The most a document's padded `.page` box may measure on one sheet, in CSS
 * px: A4's 1122.5px less the 0.4in (38.4px) strip at the bottom that holds
 * the page number - exactly the room the old print path gave a page, so a
 * document fits as many rows on a page as it always did. (The box's own
 * min-height, 1078px, still pins the totals to the bottom of the last page.) */
const PAGE_BOX_MAX_PX = 1084

/** A sheet is drawn a hair under A4's 1122.52px (297mm). Exactly 297mm can
 * round up past the paper height and push an empty page out after every
 * sheet. */
const SHEET_HEIGHT_PX = 1122

/** Stylesheet for paginated documents. Must come after the document's own
 * styles: it overrides `body`'s background for the on-screen preview and
 * fixes the `.page` box to one sheet. */
export const PAGINATE_CSS = `
  @page { size: A4; margin: 0; }
  .sheet {
    position: relative; box-sizing: content-box; width: 210mm; height: ${SHEET_HEIGHT_PX}px;
    overflow: hidden; background: #fff; break-after: page; page-break-after: always;
  }
  .sheet:last-child { break-after: auto; page-break-after: auto; }
  .sheet [data-pg-top] { display: flex; flex-direction: column; flex: none; }
  .sheet [data-pg-flow] { display: contents; }
  .sheet [data-pg-grow] { flex: 1 0 auto; }
  /* Measuring: same flex layout, but the page box takes exactly its content's
     height (no min-height, so nothing grows). */
  .sheet.pg-measuring > .page { min-height: 0; }
  /* The untouched source, shown only if pagination never ran: one continuous
     page, exactly the pre-pagination layout. */
  .sheet[data-pg-source] { height: auto; overflow: visible; }
  .sheet[data-pg-source] .sheet-footer { display: none; }
  /* A single block taller than a whole sheet (never seen in real data) gets a
     sheet that may run on, rather than being cut off. */
  .sheet[data-pg-overflow] { height: auto; min-height: ${SHEET_HEIGHT_PX}px; overflow: visible; }
  .sheet-footer {
    position: absolute; right: 0.55in; bottom: 0.25in; font-size: 8px; color: #86868b;
    -webkit-text-stroke: 0; white-space: nowrap;
  }
  [data-pg-cont-only] { display: none; }
  [data-pg-cont] [data-pg-cont-only] { display: inline; }
  /* On-screen preview (the PNG): a grey band between sheets so each page
     reads as its own sheet of paper. Print keeps the sheets back to back. */
  @media screen {
    .sheet + .sheet { border-top: 16px solid #d4d4d8; }
  }
`

/** Runs inside the headless browser - plain ES2017, no template literals,
 * nothing from the app's bundle. Sets html[data-paginated] to "done" (or
 * "error") when finished; renderPrintable waits for that. */
export const PAGINATE_SCRIPT = `
(function () {
  var doc = document;
  var root = doc.documentElement;
  if (!root.hasAttribute('data-paginate')) return;
  var LIMIT = ${PAGE_BOX_MAX_PX};

  function toArray(list) { return Array.prototype.slice.call(list); }
  function finish(state) { root.setAttribute('data-paginated', state); }

  function waitForImages(timeoutMs) {
    var pending = toArray(doc.images).filter(function (img) { return !img.complete; });
    if (!pending.length) return Promise.resolve();
    var all = Promise.all(pending.map(function (img) {
      return new Promise(function (resolve) {
        img.addEventListener('load', resolve, { once: true });
        img.addEventListener('error', resolve, { once: true });
      });
    }));
    return Promise.race([all, new Promise(function (resolve) { setTimeout(resolve, timeoutMs); })]);
  }

  function waitForFonts() {
    if (!doc.fonts) return Promise.resolve();
    var loads = [];
    doc.fonts.forEach(function (face) { loads.push(face.load().catch(function () {})); });
    return Promise.all(loads).then(function () { return doc.fonts.ready; });
  }

  // Each copy of a table on its own sheet would otherwise size its columns
  // to just its own rows, so columns would shift from page to page. Pin every
  // column to the width it has in the one full table.
  function freezeColumns(scope) {
    toArray(scope.querySelectorAll('table')).forEach(function (table) {
      var head = table.tHead;
      if (!head || !head.rows.length) return;
      var row = head.rows[head.rows.length - 1];
      var cells = toArray(row.cells);
      if (cells.some(function (cell) { return cell.colSpan > 1; })) return;
      var widths = cells.map(function (cell) { return cell.getBoundingClientRect().width; });
      cells.forEach(function (cell, i) { cell.style.width = widths[i] + 'px'; });
      table.style.tableLayout = 'fixed';
    });
  }

  function paginate() {
    var source = doc.querySelector('[data-pg-source]');
    var srcPage = source.querySelector('.page');
    var top = source.querySelector('[data-pg-top]');
    var flow = source.querySelector('[data-pg-flow]');
    var footer = source.querySelector('.sheet-footer');
    freezeColumns(flow);

    var sheets = [];
    var cur = null;

    function newSheet() {
      var sheet = doc.createElement('div');
      sheet.className = 'sheet pg-measuring';
      var page = srcPage.cloneNode(false);
      page.appendChild(top.cloneNode(true));
      sheet.appendChild(page);
      if (footer) sheet.appendChild(footer.cloneNode(true));
      doc.body.insertBefore(sheet, source);
      cur = { sheet: sheet, page: page, placed: 0, last: null };
      sheets.push(cur);
    }

    function fits() { return cur.page.getBoundingClientRect().height <= LIMIT; }

    function holderOf(el) { return el.hasAttribute('data-pg-units') ? el : el.querySelector('[data-pg-units]'); }

    // A table's header rows (and anything marked data-pg-chrome) are part of
    // every copy of the container; everything else in the holder is a unit.
    function isChrome(el) {
      return el.hasAttribute('data-pg-chrome') || el.tagName === 'THEAD' || el.tagName === 'COLGROUP' || el.tagName === 'CAPTION';
    }

    function unitsOf(holder) {
      return holder ? toArray(holder.children).filter(function (child) { return !isChrome(child); }) : [];
    }

    // A fresh copy of a container (table card) without its units, appended
    // to the current sheet.
    function openContainer(src) {
      var el = src.cloneNode(true);
      var holder = holderOf(el);
      unitsOf(holder).forEach(function (child) { holder.removeChild(child); });
      cur.page.appendChild(el);
      cur.last = { src: src, el: el, holder: holder, units: [] };
      return cur.last;
    }

    function openFor(src) {
      if (cur.last && cur.last.src === src && cur.last.el.parentNode === cur.page) return cur.last;
      return openContainer(src);
    }

    function dropIfEmpty(open) {
      if (open && !open.units.length && open.el.parentNode) {
        open.el.parentNode.removeChild(open.el);
        if (cur.last === open) cur.last = null;
      }
    }

    // Moves trailing [data-pg-lines] children of el into a continuation copy
    // until el fits; returns the continuation, or null if el can't be split.
    function splitToFit(el) {
      var lines = el.querySelector('[data-pg-lines]');
      if (!el.hasAttribute('data-pg-split') || !lines || lines.children.length < 2) return null;
      var cont = el.cloneNode(true);
      cont.setAttribute('data-pg-cont', '');
      toArray(cont.querySelectorAll('[data-pg-first]')).forEach(function (n) { n.parentNode.removeChild(n); });
      var contLines = cont.querySelector('[data-pg-lines]');
      while (contLines.firstChild) contLines.removeChild(contLines.firstChild);
      while (!fits() && lines.children.length > 1) {
        contLines.insertBefore(lines.lastElementChild, contLines.firstChild);
      }
      return contLines.children.length ? cont : null;
    }

    function placeUnit(src, unit) {
      for (var attempt = 0; attempt < 2; attempt++) {
        var open = openFor(src);
        open.holder.appendChild(unit);
        if (fits()) { open.units.push(unit); cur.placed++; return; }
        open.holder.removeChild(unit);
        var emptySheet = cur.placed === 0;
        dropIfEmpty(open);
        if (emptySheet) break;
        newSheet();
      }
      // Taller than a whole sheet on its own.
      var open2 = openFor(src);
      open2.holder.appendChild(unit);
      open2.units.push(unit);
      cur.placed++;
      var rest = splitToFit(unit);
      if (rest) { newSheet(); placeUnit(src, rest); return; }
      if (!fits()) cur.sheet.setAttribute('data-pg-overflow', '');
    }

    function tryAppend(block) {
      cur.page.appendChild(block);
      if (fits()) { cur.placed++; cur.last = null; return true; }
      cur.page.removeChild(block);
      return false;
    }

    // Puts block on a fresh sheet (or this one, if nothing is on it yet).
    function placeOnFreshSheet(block) {
      if (cur.placed > 0) newSheet();
      cur.page.appendChild(block);
      cur.placed++;
      cur.last = null;
      if (fits()) return;
      var rest = splitToFit(block);
      if (rest) { newSheet(); placeBlock(rest); return; }
      cur.sheet.setAttribute('data-pg-overflow', '');
    }

    function placeBlock(block) {
      if (tryAppend(block)) return;
      var prev = cur.last;
      if (block.hasAttribute('data-pg-keep-with-prev') && prev && prev.units.length > 1) {
        // Carry the last row over too, so the totals never sit alone under a
        // bare header on the new sheet.
        var unit = prev.units.pop();
        prev.holder.removeChild(unit);
        cur.placed--;
        newSheet();
        placeUnit(prev.src, unit);
        if (tryAppend(block)) return;
      }
      placeOnFreshSheet(block);
    }

    newSheet();
    toArray(flow.children).forEach(function (block) {
      if (block.hasAttribute('data-pg-container')) {
        var units = unitsOf(holderOf(block));
        // An empty table still prints, header and all.
        if (!units.length) { placeBlock(block); return; }
        units.forEach(function (unit) { placeUnit(block, unit); });
      } else {
        placeBlock(block);
      }
    });

    source.parentNode.removeChild(source);
    var total = sheets.length;
    sheets.forEach(function (s, i) {
      s.sheet.classList.remove('pg-measuring');
      var no = s.sheet.querySelector('[data-pg-no]');
      var tot = s.sheet.querySelector('[data-pg-total]');
      if (no) no.textContent = String(i + 1);
      if (tot) tot.textContent = String(total);
    });
    root.setAttribute('data-pg-sheets', String(total));
  }

  waitForFonts()
    .then(function () {
      paginate();
      return waitForImages(8000);
    })
    .then(function () { finish('done'); })
    .catch(function (error) {
      console.error('paginate failed', error);
      finish('error');
    });
})();
`
