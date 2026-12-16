/* Small SVG charts: one line chart and one column chart, with tooltip, keyboard and table views. */
const Charts = (() => {
  const NS = "http://www.w3.org/2000/svg";
  const HEIGHT = 220, PAD = { top: 18, right: 14, bottom: 26, left: 40 };
  const drawn = new Map(); // element -> config, so charts can redraw on resize
  let asTable = false;

  const svg = (tag, attrs = {}, text) => {
    const node = document.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const html = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const format = (value, config) => value == null ? "–" : `${value}${config.unit}`;

  function ticks(low, high, wanted = 4) {
    const raw = (high - low) / wanted || 1;
    const power = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map(m => m * power).find(s => s >= raw);
    const first = Math.floor(low / step), last = Math.ceil(high / step);
    return Array.from({ length: Math.max(last - first, 1) + 1 }, (_, i) => +((first + i) * step).toFixed(6));
  }

  function drawTable(element, config) {
    const wrap = html("div", undefined, "table-wrap"), table = html("table");
    wrap.tabIndex = 0;
    const head = html("tr");
    head.append(html("th", config.labelHead));
    config.series.forEach(s => head.append(html("th", s.name)));
    const thead = html("thead"), body = html("tbody");
    thead.append(head);
    config.labels.forEach((label, i) => {
      const row = html("tr");
      row.append(html("th", label));
      config.series.forEach(s => row.append(html("td", format(s.values[i], config))));
      body.append(row);
    });
    table.append(thead, body);
    wrap.append(table);
    element.replaceChildren(wrap);
  }

  function drawChart(element, config) {
    const width = Math.max(element.clientWidth, 240);
    const all = config.series.flatMap(s => s.values).filter(v => v != null);
    if (!all.length) return element.replaceChildren(html("p", "No data for this chart.", "empty"));

    const scale = config.max != null ? ticks(0, config.max)
      : ticks(config.fromZero ? 0 : Math.min(...all), Math.max(...all));
    const low = scale[0], high = scale.at(-1), count = config.labels.length;
    const plotW = width - PAD.left - PAD.right, plotH = HEIGHT - PAD.top - PAD.bottom;
    const slot = plotW / count;
    const x = config.type === "column" ? i => PAD.left + slot * (i + .5) : i => PAD.left + plotW * i / Math.max(count - 1, 1);
    const y = v => PAD.top + plotH * (1 - (v - low) / (high - low));

    const root = svg("svg", { viewBox: `0 0 ${width} ${HEIGHT}`, height: HEIGHT, tabindex: 0, role: "img", "aria-label": config.title });
    for (const t of scale) {
      root.append(svg("line", { class: t === low ? "axis" : "grid", x1: PAD.left, x2: width - PAD.right, y1: y(t), y2: y(t) }));
      root.append(svg("text", { x: PAD.left - 9, y: y(t) + 4.5, "text-anchor": "end" }, t.toLocaleString("en")));
    }
    const every = Math.ceil(count / Math.max(Math.floor(plotW / 62), 1));
    config.labels.forEach((label, i) => {
      if (i % every === 0) root.append(svg("text", { x: x(i), y: HEIGHT - 5, "text-anchor": "middle" }, label));
    });

    const marks = [];
    if (config.type === "column") {
      const w = Math.min(slot - 2, 24);
      config.series[0].values.forEach((v, i) => {
        if (!v) return marks.push(null);
        const top = y(v), r = Math.min(4, w / 2, y(low) - top), left = x(i) - w / 2;
        const bar = svg("path", { fill: config.series[0].color, d: `M${left} ${y(low)}V${top + r}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}V${y(low)}z` });
        root.append(bar);
        marks.push(bar);
      });
    } else {
      for (const s of config.series) {
        let path = "", pen = false;
        s.values.forEach((v, i) => {
          if (v == null) { pen = false; return; }
          path += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
          pen = true;
        });
        if (config.series.length === 1 && !s.values.includes(null)) {
          root.append(svg("path", { d: `${path}L${x(count - 1)} ${y(low)}L${x(0)} ${y(low)}z`, fill: s.color, opacity: .13 }));
        }
        root.append(svg("path", { d: path, fill: "none", stroke: s.color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
      }
    }

    if (config.marker != null && config.marker >= 0) { // a labelled "today" point
      const v = config.series[0].values[config.marker];
      if (v != null) {
        root.append(svg("circle", { cx: x(config.marker), cy: y(v), r: 5, fill: config.series[0].color, stroke: "#12233c", "stroke-width": 2 }));
        root.append(svg("text", { class: "value", x: x(config.marker), y: y(v) - 11, "text-anchor": "middle" }, `Today ${v}`));
      }
    } else { // label only the highest point of the main series
      const main = config.series[0].values, peak = Math.max(...main.filter(v => v != null)), at = main.indexOf(peak);
      if (peak > 0 || config.type !== "column") {
        const clash = config.series.slice(1).some(s => s.values[at] != null && s.values[at] >= peak && y(peak) - y(s.values[at]) < 24);
        root.append(svg("text", { class: "value", x: Math.min(Math.max(x(at), PAD.left + 16), width - 22), y: clash ? y(peak) + 20 : y(peak) - 7, "text-anchor": "middle" }, format(peak, config)));
      }
    }

    if (config.emptyNote && all.every(v => v === 0)) {
      root.append(svg("text", { class: "note", x: PAD.left + plotW / 2, y: PAD.top + plotH / 2 + 5, "text-anchor": "middle" }, config.emptyNote));
    }

    const cross = svg("line", { class: "cross", y1: PAD.top, y2: y(low), visibility: "hidden" });
    const dots = config.type === "column" ? [] : config.series.map(s => svg("circle", { r: 5, fill: s.color, stroke: "#12233c", "stroke-width": 2, visibility: "hidden" }));
    if (config.type !== "column") root.append(cross);
    root.append(...dots);

    let active = -1;
    const show = i => {
      active = i;
      cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.setAttribute("visibility", "visible");
      dots.forEach((dot, n) => {
        const v = config.series[n].values[i];
        dot.setAttribute("visibility", v == null ? "hidden" : "visible");
        if (v != null) { dot.setAttribute("cx", x(i)); dot.setAttribute("cy", y(v)); }
      });
      marks.forEach((bar, n) => bar && bar.setAttribute("opacity", n === i ? 1 : .55));
      showTooltip(root, x(i) / width, config, i);
    };
    const hide = () => {
      active = -1;
      [cross, ...dots].forEach(n => n.setAttribute("visibility", "hidden"));
      marks.forEach(bar => bar && bar.removeAttribute("opacity"));
      document.getElementById("tooltip").hidden = true;
    };
    root.addEventListener("pointermove", event => {
      const box = root.getBoundingClientRect();
      const px = (event.clientX - box.left) / box.width * width - PAD.left;
      const i = config.type === "column" ? Math.floor(px / slot) : Math.round(px / plotW * (count - 1));
      show(Math.min(Math.max(i, 0), count - 1));
    });
    root.addEventListener("pointerleave", hide);
    root.addEventListener("focus", () => root.matches(":focus-visible") && show(0));
    root.addEventListener("blur", hide);
    root.addEventListener("keydown", event => {
      if (event.key === "Escape") return hide();
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      show(Math.min(Math.max(active + step, 0), count - 1));
    });
    element.replaceChildren(root);
  }

  function showTooltip(root, ratio, config, i) {
    const tip = document.getElementById("tooltip");
    tip.replaceChildren(html("p", config.labels[i]));
    for (const s of config.series) {
      const row = html("div"), key = html("i");
      key.style.setProperty("--c", s.color);
      row.append(key, html("b", format(s.values[i], config)), html("span", s.name));
      tip.append(row);
    }
    tip.hidden = false;
    const box = root.getBoundingClientRect(), at = box.left + box.width * ratio;
    const left = at + 16 + tip.offsetWidth > innerWidth - 8 ? at - 16 - tip.offsetWidth : at + 16;
    tip.style.left = `${Math.max(left, 8)}px`;
    tip.style.top = `${Math.max(box.top + 8, 8)}px`;
  }

  const render = (element, config) => (asTable ? drawTable : drawChart)(element, config);

  let timer;
  addEventListener("resize", () => {
    clearTimeout(timer);
    timer = setTimeout(() => drawn.forEach((config, element) => render(element, config)), 150);
  });

  return {
    draw(element, config) { drawn.set(element, config); render(element, config); },
    setTables(on) { asTable = on; drawn.forEach((config, element) => render(element, config)); },
  };
})();
