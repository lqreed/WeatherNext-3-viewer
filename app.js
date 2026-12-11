/* =========================================================
 * WeatherNext 3 预报曲线台（全宽自动版）
 * ========================================================= */

const API   = 'https://ensemble-api.open-meteo.com/v1/ensemble';
const MODEL = 'google_weathernext3_ensemble_mean';
const DEFAULT_POINT = { lat: 34.52, lon: 112.41 };

/* 全部要素：每个要素独立请求，失败自动跳过
 * windDir: true 表示该变量为风向，纵轴固定 0–360、步长 90 */
const METRICS = [
  { key: 'temperature_2m',     label: '2 米温度',     unit: '°C',   color: '#2b6cff', zero: false },
  { key: 'dew_point_2m',       label: '2 米露点',     unit: '°C',   color: '#7c5cff', zero: false },
  { key: 'precipitation',      label: '降水',         unit: 'mm',   color: '#0aa2c0', zero: true  },
  { key: 'wind_speed_10m',     label: '10 米风速',    unit: 'm/s',  color: '#00b3a4', zero: true  },
  { key: 'wind_direction_10m', label: '10 米风向',    unit: '°',    color: '#4a9eff', zero: false, windDir: true },
  { key: 'wind_speed_100m',    label: '100 米风速',   unit: 'm/s',  color: '#14a89c', zero: true  },
  { key: 'wind_direction_100m',label: '100 米风向',   unit: '°',    color: '#8b7ae8', zero: false, windDir: true },
  { key: 'cloud_cover',        label: '总云量',       unit: '%',    color: '#7f8ca3', zero: true  },
  { key: 'cloud_cover_low',    label: '低云量',       unit: '%',    color: '#8fa3bd', zero: true  },
  { key: 'cloud_cover_mid',    label: '中云量',       unit: '%',    color: '#a89bc4', zero: true  },
  { key: 'cloud_cover_high',   label: '高云量',       unit: '%',    color: '#c49bb0', zero: true  },
  { key: 'pressure_msl',       label: '海平面气压',   unit: 'hPa',  color: '#e08a2e', zero: false }
];

const state = {
  lat: null,
  lon: null,
  weather: null,
  charts: new Map(),
  abort: null,
  placeSeq: 0
};

/* ---------------- 工具函数 ---------------- */
const $ = id => document.getElementById(id);

const escapeHtml = s => String(s).replace(/[&<>"']/g, c => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

function hexA(hex, a) {
  let h = hex.replace('#', '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const n = parseInt(h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

const fmtVal = v => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1));

function setStatus(text, kind) {
  const el = $('statusBadge');
  el.textContent = text;
  el.className = 'badge' + (kind ? ' ' + kind : '');
}

function formatLabel(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(s || '');
  if (!m) return s;
  return `${+m[2]}/${+m[3]} ${m[4]}:${m[5]}`;
}

/* ---------------- 每日分隔垂线插件 ---------------- */
const dailyDividerPlugin = {
  id: 'dailyDivider',
  beforeDatasetsDraw(chart) {
    const { ctx, chartArea, scales } = chart;
    const labels = chart.data.labels;
    if (!labels || !scales.x || !chartArea) return;

    ctx.save();
    ctx.strokeStyle = 'rgba(43, 108, 255, 0.16)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);

    for (let i = 0; i < labels.length; i += 24) {
      const x = scales.x.getPixelForTick(i);
      if (x == null || x < chartArea.left || x > chartArea.right) continue;
      ctx.beginPath();
      ctx.moveTo(x, chartArea.top);
      ctx.lineTo(x, chartArea.bottom);
      ctx.stroke();
    }

    ctx.restore();
  }
};

/* ---------------- 地图：高德矢量底图（无需 Key） ---------------- */
const map = L.map('map', { zoomControl: true }).setView(
  [DEFAULT_POINT.lat, DEFAULT_POINT.lon], 6
);

L.tileLayer(
  'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}',
  {
    subdomains: ['1', '2', '3', '4'],
    attribution: '© 高德地图',
    maxZoom: 18
  }
).addTo(map);

const halo = L.circleMarker([DEFAULT_POINT.lat, DEFAULT_POINT.lon], {
  radius: 16, color: '#2b6cff', weight: 1, opacity: 0.35,
  fillColor: '#2b6cff', fillOpacity: 0.12, interactive: false
}).addTo(map);

const marker = L.circleMarker([DEFAULT_POINT.lat, DEFAULT_POINT.lon], {
  radius: 7, color: '#2b6cff', weight: 3,
  fillColor: '#ffffff', fillOpacity: 1
}).addTo(map);

map.on('click', e => setLocation(e.latlng.lat, e.latlng.lng));

/* ---------------- 地名解析：BigDataCloud 主 / Nominatim 兜底 ---------------- */
async function loadPlaceName(lat, lon) {
  const seq = ++state.placeSeq;
  const el = $('locName');
  el.textContent = '解析地名中…';

  const fetchWithTimeout = (url, options = {}, timeout = 5000) => {
    const ctrl = new AbortController();
    const id = setTimeout(() => ctrl.abort(), timeout);
    return fetch(url, { ...options, signal: ctrl.signal })
      .finally(() => clearTimeout(id));
  };

  const fromBigDataCloud = async () => {
    // localityLanguage 使用 ISO 639-1 两位语言代码 zh
    const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=zh`;
    const res = await fetchWithTimeout(url, {}, 5000);
    if (!res.ok) throw new Error('bdc ' + res.status);
    const g = await res.json();
    const parts = [];
    [g.locality || g.city, g.city, g.principalSubdivision, g.countryName].forEach(v => {
      v = (v || '').trim();
      if (v && !parts.includes(v)) parts.push(v);
    });
    return parts.join(' · ') || '未知地点';
  };

  const fromNominatim = async () => {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}&accept-language=zh-CN&zoom=10`;
    const res = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, 4000);
    if (!res.ok) throw new Error('nominatim ' + res.status);
    const g = await res.json();
    const a = g.address || {};
    const parts = [];
    [a.city || a.town || a.village || a.county, a.state, a.country].forEach(v => {
      if (v && !parts.includes(v)) parts.push(v);
    });
    return parts.join(' · ') || g.display_name || '未知地点';
  };

  let name = null;
  try { name = await fromBigDataCloud(); } catch (_) { /* 静默 */ }
  if (!name) {
    try { name = await fromBigDataCloud(); } catch (_) { /* 静默 */ }
  }
  if (!name) {
    try { name = await fromNominatim(); } catch (_) { /* 静默 */ }
  }

  if (seq !== state.placeSeq) return;
  el.textContent = name || '地名解析失败';
}

function updateCoord(lat, lon) {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  $('locCoord').textContent =
    `${Math.abs(lat).toFixed(4)}°${ns}, ${Math.abs(lon).toFixed(4)}°${ew}`;
}

/* ---------------- 选点主入口 ---------------- */
function setLocation(lat, lon, { fly = false } = {}) {
  state.lat = lat;
  state.lon = lon;

  updateCoord(lat, lon);
  marker.setLatLng([lat, lon]);
  halo.setLatLng([lat, lon]);

  if (fly) {
    map.flyTo([lat, lon], Math.max(map.getZoom(), 8), { duration: 0.8 });
  }

  loadPlaceName(lat, lon);
  loadWeather(lat, lon);
}

/* ---------------- 单要素请求 ---------------- */
async function fetchMetric(metric, lat, lon, signal) {
  const buildUrl = hourly =>
    `${API}?latitude=${lat}&longitude=${lon}&hourly=${hourly}`
    + `&models=${MODEL}&wind_speed_unit=ms`;

  // 尝试 1：带 P10 / P90
  try {
    const res = await fetch(
      buildUrl(`${metric.key},${metric.key}_p10,${metric.key}_p90`),
      { signal }
    );
    if (res.ok) {
      const data = await res.json();
      if (!data.error && data.hourly && data.hourly[metric.key]) {
        return { metric, data };
      }
    }
  } catch (e) {
    if (e.name === 'AbortError') throw e;
  }

  // 尝试 2：仅均值（风向等不支持百分位的变量会走到这里）
  try {
    const res = await fetch(buildUrl(metric.key), { signal });
    if (res.ok) {
      const data = await res.json();
      if (!data.error && data.hourly && data.hourly[metric.key]) {
        return { metric, data };
      }
    }
  } catch (e) {
    if (e.name === 'AbortError') throw e;
  }

  return null;
}

/* ---------------- 天气数据：并发请求全部要素 ---------------- */
async function loadWeather(lat, lon) {
  if (state.abort) state.abort.abort();
  const ctrl = new AbortController();
  state.abort = ctrl;
  setStatus('加载中…', 'loading');

  try {
    const results = await Promise.all(
      METRICS.map(m =>
        fetchMetric(m, lat, lon, ctrl.signal).catch(e => {
          if (e.name === 'AbortError') throw e;
          return null;
        })
      )
    );

    if (ctrl.signal.aborted) return;

    const successes = results.filter(Boolean);
    if (!successes.length) {
      throw new Error('所有要素请求均失败，请检查网络后重试');
    }

    const time = successes[0].data.hourly.time || [];
    const hourly = { time };
    const hourly_units = {};

    successes.forEach(({ metric, data }) => {
      const h = data.hourly || {};
      const u = data.hourly_units || {};
      if (h[metric.key]) {
        hourly[metric.key] = h[metric.key];
        hourly_units[metric.key] = u[metric.key] || metric.unit;
      }
      if (h[metric.key + '_p10']) hourly[metric.key + '_p10'] = h[metric.key + '_p10'];
      if (h[metric.key + '_p90']) hourly[metric.key + '_p90'] = h[metric.key + '_p90'];
    });

    state.weather = { hourly, hourly_units };
    renderCharts();
    setStatus(`已加载 ${successes.length}/${METRICS.length} 项要素`, 'ok');
  } catch (err) {
    if (err.name === 'AbortError') return;
    setStatus('加载失败', 'err');
    showError(err.message || '未知错误');
  }
}

function showError(msg) {
  state.charts.forEach(c => c.destroy());
  state.charts.clear();
  $('charts').innerHTML =
    `<div class="chart-card err-card">数据加载失败：${escapeHtml(msg)}` +
    `<br><span class="hint">请检查网络连接，或稍后重试。</span></div>`;
}

/* ---------------- 图表渲染 ---------------- */
function renderCharts() {
  const box = $('charts');

  state.charts.forEach(c => c.destroy());
  state.charts.clear();
  box.innerHTML = '';

  const data = state.weather;
  if (!data) return;

  const H = data.hourly || {};
  const units = data.hourly_units || {};
  const labels = (H.time || []).map(formatLabel);

  const list = METRICS.filter(m => H[m.key] && H[m.key].some(v => v != null));
  if (!list.length) {
    box.innerHTML = '<div class="chart-card">暂无可显示的要素数据</div>';
    return;
  }

  list.forEach((m, i) => {
    const card = document.createElement('div');
    card.className = 'chart-card';
    card.style.animationDelay = (i * 60) + 'ms';
    card.innerHTML = `
      <div class="chart-head">
        <div class="chart-title">${m.label}</div>
        <div class="chart-unit">${escapeHtml(units[m.key] || m.unit)}</div>
      </div>
      <div class="chart-body"><canvas></canvas></div>`;
    box.appendChild(card);

    const mean = H[m.key] || [];
    const p10 = H[m.key + '_p10'] || [];
    const p90 = H[m.key + '_p90'] || [];

    const hasBand =
      p10.some(v => v != null) && p90.some(v => v != null);

    const datasets = [];

    if (hasBand) {
      datasets.push({
        label: 'P90',
        data: p90,
        borderColor: 'transparent',
        backgroundColor: hexA(m.color, 0.14),
        pointRadius: 0,
        tension: 0.35,
        fill: '+1'
      });
      datasets.push({
        label: 'P10',
        data: p10,
        borderColor: 'transparent',
        backgroundColor: 'transparent',
        pointRadius: 0,
        tension: 0.35,
        fill: false
      });
    }

    datasets.push({
      label: '集合均值',
      data: mean,
      borderColor: m.color,
      backgroundColor: m.color,
      borderWidth: 2,
      pointRadius: 0,
      pointHoverRadius: 4,
      tension: 0.35,
      fill: false
    });

    const unitText = units[m.key] || m.unit;

    // 风向图：纵轴固定 0–360，步长 90，得到 0 / 90 / 180 / 270 / 360 五个刻度
    // 其他要素：沿用原来的自动缩放 / beginAtZero 逻辑
    const yAxis = m.windDir
      ? {
          min: 0,
          max: 360,
          grid: { color: 'rgba(125, 150, 180, 0.16)' },
          border: { display: false },
          ticks: {
            stepSize: 90,
            color: '#8496ad',
            font: { size: 11 }
          },
          title: {
            display: true,
            text: unitText,
            color: '#a3b1c4',
            font: { size: 10.5 }
          }
        }
      : {
          beginAtZero: m.zero,
          grid: { color: 'rgba(125, 150, 180, 0.16)' },
          border: { display: false },
          ticks: {
            color: '#8496ad',
            font: { size: 11 },
            maxTicksLimit: 6
          },
          title: {
            display: true,
            text: unitText,
            color: '#a3b1c4',
            font: { size: 10.5 }
          }
        };

    const chart = new Chart(card.querySelector('canvas'), {
      type: 'line',
      data: { labels, datasets },
      plugins: [dailyDividerPlugin],
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        animation: { duration: 600, easing: 'easeOutQuart' },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: 'rgba(15, 33, 56, 0.94)',
            padding: 10,
            cornerRadius: 8,
            displayColors: false,
            titleFont: { size: 11.5 },
            bodyFont: { size: 12 },
            callbacks: {
              label: ctx => {
                if (ctx.parsed.y === null || ctx.parsed.y === undefined) return null;
                return `${ctx.dataset.label}：${fmtVal(ctx.parsed.y)} ${unitText}`;
              }
            }
          }
        },
        scales: {
          x: {
            grid: { display: false },
            border: { color: '#dbe6f2' },
            ticks: {
              autoSkip: false,
              maxRotation: 0,
              color: '#8496ad',
              font: { size: 11 },
              callback: function (value, index) {
                if (index % 24 === 0) return this.getLabelForValue(value);
                return '';
              }
            }
          },
          y: yAxis
        }
      }
    });

    state.charts.set(m.key, chart);
  });
}

/* ---------------- 定位按钮 ---------------- */
$('btnLocate').addEventListener('click', () => {
  const btn = $('btnLocate');

  if (!navigator.geolocation) {
    setStatus('浏览器不支持定位', 'err');
    return;
  }

  if (!window.isSecureContext) {
    setStatus('定位需要 HTTPS 或 localhost 环境，请在地图上手动选点', 'err');
    return;
  }

  btn.disabled = true;
  btn.textContent = '定位中…';

  const onSuccess = pos => {
    btn.disabled = false;
    btn.textContent = '定位到当前位置';
    setLocation(pos.coords.latitude, pos.coords.longitude, { fly: true });
  };

  const onFinalError = err => {
    btn.disabled = false;
    btn.textContent = '定位到当前位置';
    let msg;
    if (err.code === err.PERMISSION_DENIED) {
      msg = '定位被拒绝，请在浏览器设置中允许定位，或在地图上手动选点';
    } else if (err.code === err.TIMEOUT) {
      msg = '定位超时：请检查系统定位服务是否开启，或在地图上手动选点';
    } else if (err.code === err.POSITION_UNAVAILABLE) {
      msg = '定位不可用：请检查网络与系统定位服务，或在地图上手动选点';
    } else {
      msg = '定位失败：' + err.message;
    }
    setStatus(msg, 'err');
  };

  navigator.geolocation.getCurrentPosition(
    onSuccess,
    err => {
      if (err.code === err.PERMISSION_DENIED) {
        onFinalError(err);
        return;
      }
      navigator.geolocation.getCurrentPosition(
        onSuccess,
        onFinalError,
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
      );
    },
    { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 }
  );
});

/* ---------------- 窗口缩放时重新计算图表尺寸 ---------------- */
let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    state.charts.forEach(chart => {
      try { chart.resize(); } catch (_) {}
    });
  }, 150);
});

/* ---------------- 初始化 ---------------- */
updateCoord(DEFAULT_POINT.lat, DEFAULT_POINT.lon);
loadPlaceName(DEFAULT_POINT.lat, DEFAULT_POINT.lon);
loadWeather(DEFAULT_POINT.lat, DEFAULT_POINT.lon);

if (navigator.geolocation && window.isSecureContext) {
  navigator.geolocation.getCurrentPosition(
    pos => setLocation(pos.coords.latitude, pos.coords.longitude, { fly: true }),
    () => {},
    { enableHighAccuracy: false, timeout: 8000, maximumAge: 600000 }
  );
}