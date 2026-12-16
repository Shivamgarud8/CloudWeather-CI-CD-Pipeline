/* Talks to the API and fills the dashboard. All API text goes in through textContent. */
const $ = id => document.getElementById(id);
const DEFAULT_PLACE = { name: "Pune", region: "Maharashtra", country: "India", latitude: 18.51957, longitude: 73.85535 };
const REFRESH_MS = 10 * 60 * 1000;

const make = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
const set = (id, value) => { $(id).textContent = value ?? "–"; };
const degrees = value => value == null ? "–" : `${Math.round(value)}°`;
const area = place => [...new Set([place.region, place.country])].filter(v => v && v !== place.name).join(", ");
const icon = (scene, isDay = true) => `#i-${scene === "clear" ? (isDay ? "sun" : "moon") : scene}`;
const svgIcon = scene => {
  const node = document.createElementNS("http://www.w3.org/2000/svg", "svg"), use = document.createElementNS(node.namespaceURI, "use");
  use.setAttribute("href", icon(scene));
  node.setAttribute("aria-hidden", "true");
  node.append(use);
  return node;
};
const remember = place => { try { localStorage.setItem("place", JSON.stringify(place)); } catch { /* storage may be blocked */ } };
const recall = () => { try { return JSON.parse(localStorage.getItem("place")); } catch { return null; } };

async function api(path, options) {
  let response, body;
  try {
    response = await fetch(path, options);
    body = await response.json();
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new Error("Could not reach the CloudWeather server. Check that it is running.");
  }
  if (!response.ok) throw new Error(body.error || "Something went wrong. Try again.");
  return body;
}

function showMessage(text) {
  $("message").textContent = text || "";
  $("message").hidden = !text;
}

/* Loading a place */
let current = null, request = null, timezone = null;

async function load(query, { save = true, quiet = false } = {}) {
  request?.abort();
  const mine = request = new AbortController();
  const params = new URLSearchParams(query.city ? { city: query.city }
    : { lat: query.latitude, lon: query.longitude, name: query.name, region: query.region || "", country: query.country || "" });
  if (!save) params.set("save", "0");
  $("dashboard").setAttribute("aria-busy", "true");
  try {
    const data = await api(`/api/dashboard?${params}`, { signal: mine.signal });
    showMessage("");
    current = data.place;
    remember(data.place);
    render(data);
    if (save) loadHistory();
  } catch (error) {
    if (error.name === "AbortError") return; // a newer search took over
    if (!quiet) showMessage(error.message);
    if (!current) set("place-name", "No data yet");
  } finally {
    if (mine === request) $("dashboard").setAttribute("aria-busy", "false");
  }
}

/* Filling the page */
function render(data) {
  const { place, current: now, today, air, water, hourly, daily, outdoor } = data;
  $("dashboard").classList.remove("is-empty");
  document.title = `${place.name} ${degrees(now.temperature)} | CloudWeather`;
  Glass.setScene(now.scene, now.is_day);
  Glass.setLevel(now.humidity);

  set("place-name", place.name);
  set("place-area", area(place));
  set("temperature", degrees(now.temperature));
  set("condition", now.condition);
  $("condition-icon").setAttribute("href", icon(now.scene, now.is_day));
  set("temp-min", degrees(today.min));
  set("temp-max", degrees(today.max));
  set("feels-like", degrees(now.feels_like));
  set("humidity", `${now.humidity}%`);
  timezone = place.timezone;
  tick();

  set("score", outdoor.score);
  set("score-label", outdoor.label);
  $("score-bar").style.width = `${outdoor.score}%`;
  $("score-reasons").replaceChildren(...(outdoor.penalties.length ? outdoor.penalties : [{ name: "Nothing is holding it back", points: 0 }]).map(p => {
    const row = make("li");
    row.append(make("span", p.name));
    if (p.points) row.append(make("b", `−${p.points}`));
    return row;
  }));

  $("insights").replaceChildren(...data.insights.map(note => {
    const box = make("div");
    box.append(make("dt", note.topic), make("dd", note.text));
    return box;
  }));

  renderAir(air);
  renderWater(water);
  renderTiles(now, today, place.local_time);
  renderCharts(hourly, air, water.river, place.local_time.slice(0, 10));
  renderWeek(daily);
}

function tick() {
  if (!timezone) return;
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  set("clock", `${time.format(new Date())} local time`);
}

function renderAir(air) {
  $("air-body").hidden = !air;
  $("air-empty").hidden = !!air;
  if (!air) return;
  set("aqi", air.aqi);
  set("aqi-label", air.label);
  $("aqi-dot").style.setProperty("--c", `var(--${air.status})`);
  const stops = [0, 50, 100, 200, 300], i = Math.min(stops.findLastIndex(s => air.aqi >= s), 3);
  const inside = Math.min((air.aqi - stops[i]) / (stops[i + 1] - stops[i]), 1);
  $("aqi-marker").style.left = `${(i + inside) * 25}%`;
  $("pollutants").replaceChildren(...air.pollutants.map(p => {
    const row = make("li"), bar = make("div", undefined, "bar"), fill = make("i");
    bar.classList.toggle("over", p.value > p.guideline);
    fill.style.width = `${Math.min(p.value / p.guideline * 50, 100)}%`; // guideline sits at the middle
    bar.append(fill);
    bar.title = `WHO guideline ${p.guideline} µg/m³`;
    row.append(make("span", p.name), bar, make("b", p.value < 100 ? p.value.toFixed(1) : Math.round(p.value).toLocaleString("en")));
    return row;
  }));
}

function renderWater(water) {
  const facts = [
    ["Rain right now", water.rain_now_mm, "mm"],
    ["Rain today", water.rain_today_mm, "mm"],
    ["Rain in the next 24 hours", water.rain_next_24h_mm, "mm"],
    ["Soil moisture at the surface", water.soil_moisture_pct, "%"],
    ["River flow today", water.river?.now, "m³/s"],
    ["Sea level against average", water.sea?.level_m, "m"],
    ["Wave height", water.sea?.wave_m, "m"],
    ["Sea temperature", water.sea?.temperature, "°C"],
  ];
  $("water").replaceChildren(...facts.filter(([, value]) => value != null).map(([label, value, unit]) => {
    const row = make("div"), figure = make("dd", String(value));
    figure.append(make("small", unit));
    row.append(make("dt", label), figure);
    return row;
  }));
  const missing = [!water.river && "river", !water.sea && "sea"].filter(Boolean);
  set("water-note", (water.river ? "River flow is a model estimate for the largest river nearby. " : "")
    + (missing.length ? `No ${missing.join(" or ")} data for this place.` : ""));
}

function renderTiles(now, today, localTime) {
  const points = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  set("wind", Math.round(now.wind_speed));
  set("wind-note", `From ${points[Math.round(now.wind_direction / 45) % 8]}, gusts ${Math.round(now.wind_gusts)}`);
  $("wind-arrow").style.transform = `rotate(${now.wind_direction + 180}deg)`; // points where the wind goes

  const uv = now.uv_index;
  set("uv", uv == null ? "–" : Math.round(uv));
  const band = uv == null ? "" : uv < 3 ? "Low" : uv < 6 ? "Moderate" : uv < 8 ? "High" : uv < 11 ? "Very high" : "Extreme";
  set("uv-note", [band, today.uv_max != null && `peak today ${Math.round(today.uv_max)}`].filter(Boolean).join(", "));

  set("pressure", Math.round(now.pressure));
  set("pressure-note", now.pressure < 1005 ? "Low, often unsettled" : now.pressure > 1020 ? "High, often settled" : "Normal");
  set("visibility", now.visibility_km);
  set("visibility-note", `${now.cloud_cover}% cloud cover`);
  set("dew", degrees(now.dew_point));
  set("dew-note", now.dew_point == null ? "" : now.dew_point < 10 ? "Dry air" : now.dew_point < 16 ? "Comfortable" : now.dew_point < 21 ? "Humid" : "Very humid");

  set("sunrise", today.sunrise.slice(11));
  set("sunset", today.sunset.slice(11));
  const minutes = iso => +iso.slice(11, 13) * 60 + +iso.slice(14, 16);
  const part = (minutes(localTime) - minutes(today.sunrise)) / (minutes(today.sunset) - minutes(today.sunrise));
  const up = part >= 0 && part <= 1, angle = Math.PI * (1 - part);
  $("sun-dot").setAttribute("visibility", up ? "visible" : "hidden");
  if (up) {
    $("sun-dot").setAttribute("cx", 60 + 52 * Math.cos(angle));
    $("sun-dot").setAttribute("cy", 52 - 46 * Math.sin(angle));
  }
}

function renderCharts(hourly, air, river, todayDate) {
  const hours = list => list.map(t => t.slice(11, 16));
  const blue = "var(--series-1)", orange = "var(--series-2)";
  Charts.draw($("chart-temperature"), {
    type: "line", title: "Temperature and feels-like temperature for the next 24 hours", labelHead: "Time", unit: "°", labels: hours(hourly.time),
    series: [{ name: "Temperature", color: blue, values: hourly.temperature }, { name: "Feels like", color: orange, values: hourly.feels_like }],
  });
  Charts.draw($("chart-rain"), {
    type: "column", title: "Chance of rain for the next 24 hours", labelHead: "Time", unit: "%", max: 100, emptyNote: "No rain expected", labels: hours(hourly.time),
    series: [{ name: "Chance of rain", color: blue, values: hourly.rain_probability }],
  });
  $("figure-aqi").hidden = !air;
  $("figure-river").hidden = !river;
  $("figure-aqi").classList.toggle("wide", !river);
  $("figure-river").classList.toggle("wide", !air);
  if (air) Charts.draw($("chart-aqi"), {
    type: "line", title: "Air quality index for the next 24 hours", labelHead: "Time", unit: "", fromZero: true, labels: hours(air.hourly.time),
    series: [{ name: "US AQI", color: blue, values: air.hourly.aqi }],
  });
  if (river) Charts.draw($("chart-river"), {
    type: "line", title: "River flow, five days back and a week ahead", labelHead: "Day", unit: "", fromZero: true, marker: river.time.indexOf(todayDate),
    labels: river.time.map(d => new Date(`${d}T00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" })),
    series: [{ name: "River flow, m³/s", color: blue, values: river.flow }],
  });
}

function renderWeek(daily) {
  const low = Math.min(...daily.map(d => d.min)), span = Math.max(...daily.map(d => d.max)) - low || 1;
  $("week").replaceChildren(...daily.map((day, i) => {
    const row = make("li"), picture = svgIcon(day.scene), range = make("div", undefined, "range"), bar = make("i");
    picture.setAttribute("aria-hidden", "false");
    picture.setAttribute("role", "img");
    picture.setAttribute("aria-label", day.condition);
    bar.style.left = `${(day.min - low) / span * 100}%`;
    bar.style.right = `${100 - (day.max - low) / span * 100}%`;
    range.append(bar);
    range.title = `${day.condition}, ${day.rain_mm ?? 0} mm of rain`;
    row.append(
      make("span", i === 0 ? "Today" : new Date(`${day.date}T00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric" })),
      picture, make("span", day.rain_probability == null ? "" : `${day.rain_probability}%`, "rain"),
      make("span", degrees(day.min), "low"), range, make("b", degrees(day.max)));
    row.children[2].title = "Chance of rain";
    return row;
  }));
}

/* Search history */
async function loadHistory() {
  let rows = [], note = "Places you search for will show up here.";
  try { rows = (await api("/api/history")).results; } catch (error) { note = error.message; }
  $("clear-history").hidden = !rows.length;
  $("history-empty").hidden = !!rows.length;
  $("history-empty").textContent = note;
  $("history").replaceChildren(...rows.map(row => {
    const item = make("li"), button = make("button");
    button.type = "button";
    button.append(
      make("b", row.name), make("b", degrees(row.temperature), "right"),
      make("span", new Date(row.searched_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }), "soft"),
      make("span", [row.aqi != null && `AQI ${row.aqi}`, row.humidity != null && `humidity ${Math.round(row.humidity)}%`].filter(Boolean).join(", "), "soft right"));
    button.addEventListener("click", () => { load(row); scrollTo({ top: 0, behavior: "smooth" }); });
    item.append(button);
    return item;
  }));
}
$("clear-history").addEventListener("click", async () => {
  try { await api("/api/history", { method: "DELETE" }); loadHistory(); } catch (error) { showMessage(error.message); }
});

/* Search box with suggestions */
const input = $("search-input"), list = $("suggestions");
let options = [], active = -1, typing, lookup;

function closeList() {
  clearTimeout(typing);
  lookup?.abort();
  list.hidden = true; options = []; active = -1;
  input.setAttribute("aria-expanded", "false");
  input.removeAttribute("aria-activedescendant");
}
function choose(place) {
  input.value = "";
  closeList();
  input.blur();
  load(place);
}
function highlight(index) {
  active = index;
  [...list.children].forEach((node, i) => node.setAttribute("aria-selected", i === active));
  if (active >= 0) input.setAttribute("aria-activedescendant", `option-${active}`);
}
input.addEventListener("input", () => {
  clearTimeout(typing);
  lookup?.abort();
  const text = input.value.trim();
  if (text.length < 2) return closeList();
  typing = setTimeout(async () => {
    lookup = new AbortController();
    try { options = (await api(`/api/search?q=${encodeURIComponent(text)}`, { signal: lookup.signal })).results; } catch { return; }
    list.replaceChildren(...options.map((place, i) => {
      const node = make("li", place.name);
      node.id = `option-${i}`;
      node.setAttribute("role", "option");
      node.append(make("span", area(place)));
      node.addEventListener("pointerdown", event => { event.preventDefault(); choose(place); });
      return node;
    }));
    highlight(-1);
    list.hidden = !options.length;
    input.setAttribute("aria-expanded", String(!!options.length));
  }, 220);
});
input.addEventListener("keydown", event => {
  if (event.key === "Escape") return closeList();
  if (!options.length || !["ArrowDown", "ArrowUp"].includes(event.key)) return;
  event.preventDefault();
  highlight((active + (event.key === "ArrowDown" ? 1 : active < 0 ? 0 : -1) + options.length) % options.length);
});
input.addEventListener("blur", closeList);
$("search-form").addEventListener("submit", event => {
  event.preventDefault();
  const city = input.value.trim();
  if (active >= 0) return choose(options[active]);
  if (!city) return input.focus();
  choose({ city });
});

$("locate").addEventListener("click", () => {
  if (!navigator.geolocation) return showMessage("This browser cannot share your location. Search for your city instead.");
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => load({ name: "My location", latitude: coords.latitude.toFixed(4), longitude: coords.longitude.toFixed(4) }),
    () => showMessage("Your location is not available. Allow location access, or search for your city instead."),
    { timeout: 10000, maximumAge: 300000 });
});

$("toggle-tables").addEventListener("click", event => {
  const on = event.currentTarget.getAttribute("aria-pressed") !== "true";
  event.currentTarget.setAttribute("aria-pressed", String(on));
  event.currentTarget.textContent = on ? "Show as charts" : "Show as tables";
  Charts.setTables(on);
});

setInterval(tick, 1000);
setInterval(() => { if (current && !document.hidden) load(current, { save: false, quiet: true }); }, REFRESH_MS);
load(recall() || DEFAULT_PLACE, { save: false });
loadHistory();
