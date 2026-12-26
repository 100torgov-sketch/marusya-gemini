import { GoogleGenAI } from '@google/genai';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const MODEL = 'gemini-3.5-flash-lite';
const TTS_MODEL = 'gemini-3.8-flash-lite-tts';
const TTS_VOICE = 'Charon'; // Мужской спокойный голос (можно поменять на Puck, Fenrir, Kore)
const DEFAULT_CITY = 'Оренбург';
const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 МБ
const OSM_HEADERS = {
  'User-Agent': 'JarvisTelegramBot/1.0 (personal-assistant)',
  'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8'
};

const WEATHER_CODES = {
  0: 'ясно',
  1: 'преимущественно ясно',
  2: 'переменная облачность',
  3: 'пасмурно',
  45: 'туман',
  48: 'изморозь',
  51: 'слабая морось',
  53: 'морось',
  55: 'сильная морось',
  61: 'небольшой дождь',
  63: 'дождь',
  65: 'сильный дождь',
  66: 'ледяной дождь',
  67: 'сильный ледяной дождь',
  71: 'небольшой снег',
  73: 'снег',
  75: 'сильный снег',
  77: 'снежные зёрна',
  80: 'кратковременный дождь',
  81: 'ливень',
  82: 'сильный ливень',
  85: 'снегопад',
  86: 'сильный снегопад',
  95: 'гроза',
  96: 'гроза с градом',
  99: 'сильная гроза с градом'
};

const WEATHER_STOP_WORDS = new Set([
  'понедельник', 'вторник', 'среду', 'четверг', 'пятницу', 'субботу', 'воскресенье',
  'выходные', 'будни', 'утром', 'днем', 'днём', 'вечером', 'ночью',
  'сегодня', 'завтра', 'послезавтра', 'сейчас', 'ближайшие', 'эту', 'этот', 'этом',
  'течение', 'целом', 'среднем', 'городе', 'области', 'регионе', 'январе', 'феврале',
  'марте', 'апреле', 'мае', 'июне', 'июле', 'августе', 'сентябре', 'октябре', 'ноябре', 'декабре'
]);

const NEARBY_CATEGORIES = [
  { re: /(аптек|лекарств)/i, filter: '["amenity"="pharmacy"]', label: 'Аптека' },
  { re: /(заправк|азс|бензин)/i, filter: '["amenity"="fuel"]', label: 'АЗС' },
  { re: /(банкомат|atm)/i, filter: '["amenity"="atm"]', label: 'Банкомат' },
  { re: /\bбанк/i, filter: '["amenity"="bank"]', label: 'Банк' },
  { re: /(кофе|кафе|кофейн)/i, filter: '["amenity"~"cafe|fast_food"]', label: 'Кафе' },
  { re: /(ресторан|поесть|еда|столов|шаурм|пицц)/i, filter: '["amenity"~"restaurant|cafe|fast_food"]', label: 'Поесть' },
  { re: /(магазин|продукт|супермаркет)/i, filter: '["shop"~"supermarket|convenience"]', label: 'Магазин' },
  { re: /(больниц|поликлиник|клиник|врач|травмпункт)/i, filter: '["amenity"~"hospital|clinic|doctors"]', label: 'Медицина' },
  { re: /(парковк|стоянк)/i, filter: '["amenity"="parking"]', label: 'Парковка' },
  { re: /(почт)/i, filter: '["amenity"="post_office"]', label: 'Почта' },
  { re: /(отел|гостиниц|хостел|мотел)/i, filter: '["tourism"~"hotel|hostel|motel|guest_house"]', label: 'Отель' },
  { re: /(автосервис|шиномонтаж|\bсто\b|ремонт\s+авто)/i, filter: '["shop"="car_repair"]', label: 'Автосервис' },
  { re: /(мойк|автомойк)/i, filter: '["amenity"="car_wash"]', label: 'Автомойка' },
  { re: /(полиц|гибдд|мвд)/i, filter: '["amenity"="police"]', label: 'Полиция' }
];

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function isWeatherQuery(text) {
  if (!text) return false;
  const hasWeatherWord = /(погод|температур|градус|осадк|дожд[ья]|снег|мороз|метел|прогноз\s+погод)/i.test(text);
  const isNonWeather = /(тел[аеу]|су-?вид|духовк|вод[ыеу]|мяс[ао]|процессор|видеокарт|кипени|алкогол|водк|двигател|масл[ае])/i.test(text);
  return hasWeatherWord && !isNonWeather;
}

function extractCityFromWeatherQuery(text) {
  const cleaned = (text || '').replace(/[?!,;()"]/g, ' ').replace(/\s+/g, ' ').trim();
  const regex = /(?:^|\s)(?:в|во|по)\s+(?:(?:г|гор|город|городе|с|село|селе|п|поселок|посёлок|поселке|посёлке)\.?\s+)?([а-яёa-z][а-яёa-z-]*(?:\s+[а-яёa-z][а-яёa-z-]*)?)/gi;

  let match;
  while ((match = regex.exec(cleaned)) !== null) {
    const words = match[1].trim().split(/\s+/);
    const filtered = [];
    for (const w of words) {
      if (WEATHER_STOP_WORDS.has(w.toLowerCase())) break;
      filtered.push(w);
    }
    if (filtered.length > 0) {
      return filtered.join(' ');
    }
  }
  return '';
}

function needsSearch(text) {
  return /(новост|курс|доллар|евро|биткоин|рубл|цена|стоит|сейчас|сегодня|вчера|завтра|последн|свеж|актуальн|найди|поищи|погугли|в интернете|матч|пробки|закон|ставка цб)/i.test(text);
}

function extractFirstUrl(text) {
  const m = (text || '').match(/https?:\/\/[^\s<>()]+/i);
  return m ? m[0].replace(/[.,!?;:]+$/, '') : null;
}

function cleanForTts(text) {
  return (text || '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[*_`#~>]/g, '')
    .replace(/•/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1200);
}

// --- Карты и геолокация ---

function parseCoords(text) {
  const m = (text || '').trim().match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const lat = parseFloat(m[1]);
  const lon = parseFloat(m[2]);
  if (Number.isNaN(lat) || Number.isNaN(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return null;
  }
  return { lat, lon };
}

function buildPointLinks(lat, lon) {
  const latF = Number(lat).toFixed(6);
  const lonF = Number(lon).toFixed(6);
  return (
    `Яндекс Карты: https://yandex.ru/maps/?pt=${lonF},${latF}&z=16&l=map\n` +
    `Google Карты: https://www.google.com/maps/search/?api=1&query=${latF},${lonF}`
  );
}

function buildRouteLinks(lat1, lon1, lat2, lon2) {
  const aLat = Number(lat1).toFixed(6);
  const aLon = Number(lon1).toFixed(6);
  const bLat = Number(lat2).toFixed(6);
  const bLon = Number(lon2).toFixed(6);
  return (
    `Яндекс Карты: https://yandex.ru/maps/?rtext=${aLat},${aLon}~${bLat},${bLon}&rtt=auto\n` +
    `Google Карты: https://www.google.com/maps/dir/?api=1&origin=${aLat},${aLon}&destination=${bLat},${bLon}&travelmode=driving`
  );
}

function haversineMeters(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatDistance(meters) {
  if (meters < 1000) return `${Math.round(meters)} м`;
  return `${(meters / 1000).toFixed(1)} км`;
}

function formatDuration(seconds) {
  const totalMin = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours === 0) return `${mins} мин`;
  if (mins === 0) return `${hours} ч`;
  return `${hours} ч ${mins} мин`;
}

async function reverseGeocode(lat, lon) {
  try {
    const resp = await fetchWithTimeout(
      `https://nominatim.openstreetmap.org/reverse?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}&format=json&accept-language=ru`,
      { headers: OSM_HEADERS },
      6000
    );
    if (!resp.ok) return null;
    const data = await resp.json();
    return data.display_name || null;
  } catch (e) {
    console.error('Reverse geocode error:', e.message || e);
    return null;
  }
}

async function geocodeAddress(query) {
  const coords = parseCoords(query);
  if (coords) {
    const address = await reverseGeocode(coords.lat, coords.lon);
    return {
      lat: coords.lat,
      lon: coords.lon,
      title: `${coords.lat.toFixed(5)}, ${coords.lon.toFixed(5)}`,
      address: address || 'Точка по координатам'
    };
  }

  const resp = await fetchWithTimeout(
    `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=json&limit=1&accept-language=ru`,
    { headers: OSM_HEADERS },
    6000
  );
  if (!resp.ok) throw new Error(`Nominatim HTTP ${resp.status}`);
  const list = await resp.json();
  const item = list?.[0];
  if (!item) return null;

  return {
    lat: parseFloat(item.lat),
    lon: parseFloat(item.lon),
    title: item.name || query.slice(0, 60),
    address: item.display_name || query
  };
}

function escapeOverpassRegex(str) {
  return (str || '').replace(/[\\^$.*+?()[\]{}|"]/g, '\\$&').trim();
}

async function searchNearbyPlaces(lat, lon, query) {
  const matched = NEARBY_CATEGORIES.find((c) => c.re.test(query));
  const fallbackName = escapeOverpassRegex(query);
  const filter = matched ? matched.filter : `["name"~"${fallbackName}",i]`;
  const defaultTitle = matched ? matched.label : query;

  const radii = [2500, 6000];
  for (const radius of radii) {
    const overpassQuery = `[out:json][timeout:10];nwr${filter}(around:${radius},${lat},${lon});out center 25;`;
    const resp = await fetchWithTimeout(
      'https://overpass-api.de/api/interpreter',
      {
        method: 'POST',
        headers: {
          ...OSM_HEADERS,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: `data=${encodeURIComponent(overpassQuery)}`
      },
      10000
    );
    if (!resp.ok) throw new Error(`Overpass HTTP ${resp.status}`);
    const data = await resp.json();
    const elements = Array.isArray(data.elements) ? data.elements : [];

    const places = [];
    for (const el of elements) {
      const pLat = el.lat ?? el.center?.lat;
      const pLon = el.lon ?? el.center?.lon;
      if (typeof pLat !== 'number' || typeof pLon !== 'number') continue;

      const tags = el.tags || {};
      const title = tags.name || tags.brand || tags.operator || defaultTitle;
      const street = tags['addr:street'] || '';
      const house = tags['addr:housenumber'] || '';
      const city = tags['addr:city'] || '';
      const addrParts = [street && house ? `${street}, ${house}` : street, city].filter(Boolean);
      const dist = haversineMeters(lat, lon, pLat, pLon);

      places.push({
        lat: pLat,
        lon: pLon,
        title,
        address: addrParts.join(', ') || `${pLat.toFixed(5)}, ${pLon.toFixed(5)}`,
        hours: tags.opening_hours || '',
        distance: dist
      });
    }

    if (places.length > 0) {
      places.sort((a, b) => a.distance - b.distance);
      return { places: places.slice(0, 4), radius };
    }
  }

  return { places: [], radius: 6000 };
}

async function getDrivingRoute(fromPoint, toPoint) {
  const url = `https://router.project-osrm.org/route/v1/driving/${fromPoint.lon},${fromPoint.lat};${toPoint.lon},${toPoint.lat}?overview=false`;
  const resp = await fetchWithTimeout(url, { headers: OSM_HEADERS }, 7000);
  if (!resp.ok) return null;
  const data = await resp.json();
  const route = data.routes?.[0];
  if (!route) return null;
  return {
    distanceMeters: route.distance,
    durationSeconds: route.duration
  };
}

// --- Озвучка (TTS) ---

function wrapPcmAsWav(pcmBuffer, sampleRate = 24000, channels = 1, bitDepth = 16) {
  const byteRate = (sampleRate * channels * bitDepth) / 8;
  const blockAlign = (channels * bitDepth) / 8;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuffer.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitDepth, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmBuffer.length, 40);
  return Buffer.concat([header, pcmBuffer]);
}

async function synthesizeSpeech(text) {
  const prepared = cleanForTts(text);
  if (!prepared) throw new Error('Empty text for TTS');

  const result = await ai.models.generateContent({
    model: TTS_MODEL,
    contents: prepared,
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: TTS_VOICE
          }
        }
      }
    }
  });

  const parts = result.candidates?.[0]?.content?.parts || [];
  const audioPart = parts.find((p) => p.inlineData?.data);
  if (!audioPart?.inlineData?.data) {
    throw new Error('TTS returned no audio data');
  }

  let buffer = Buffer.from(audioPart.inlineData.data, 'base64');
  const mime = (audioPart.inlineData.mimeType || 'audio/wav').toLowerCase();

  const hasRiffHeader = buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'RIFF';
  if (!hasRiffHeader && (mime.includes('pcm') || mime.includes('l16') || mime === 'audio/wav')) {
    const rateMatch = mime.match(/rate=(\d+)/);
    const sampleRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
    buffer = wrapPcmAsWav(buffer, sampleRate, 1, 16);
  }

  return {
    buffer,
    mimeType: 'audio/wav',
    fileName: 'jarvis.wav'
  };
}

async function sendAudioFile(token, chatId, audioBuffer, fileName, mimeType, title = 'Ответ Джарвиса') {
  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append('title', title.slice(0, 60));
  form.append('performer', 'Джарвис');
  form.append('audio', new Blob([audioBuffer], { type: mimeType }), fileName);

  const resp = await fetchWithTimeout(
    `https://api.telegram.org/bot${token}/sendAudio`,
    { method: 'POST', body: form },
    15000
  );
  if (!resp.ok) {
    console.error('Telegram sendAudio error:', resp.status, await resp.text());
    throw new Error(`sendAudio failed: ${resp.status}`);
  }
}

// --- Веб, курсы и погода ---

async function fetchPageText(url) {
  try {
    const resp = await fetchWithTimeout(
      url,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; JarvisBot/1.0)',
          'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8'
        }
      },
      6000
    );
    if (!resp.ok) return '';
    const contentType = resp.headers.get('content-type') || '';
    if (!contentType.includes('text/') && !contentType.includes('json') && !contentType.includes('xml')) {
      return '';
    }
    const html = await resp.text();
    const clean = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/\s+/g, ' ')
      .trim();
    return clean.slice(0, 8000);
  } catch (e) {
    console.error('Page fetch error:', e.message || e);
    return '';
  }
}

async function searchWeb(query) {
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey) return { context: '', sources: [] };

  const todayStr = new Date().toLocaleDateString('ru-RU', { timeZone: 'Asia/Yekaterinburg' });
  const enrichedQuery = /\b202\d\b/.test(query) ? query : `${query} (${todayStr})`;

  try {
    const resp = await fetchWithTimeout(
      'https://api.tavily.com/search',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          api_key: apiKey,
          query: enrichedQuery,
          search_depth: 'basic',
          max_results: 5,
          include_answer: true
        })
      },
      5000
    );

    if (!resp.ok) return { context: '', sources: [] };
    const data = await resp.json();

    const parts = [];
    const sources = [];
    if (data.answer) parts.push(`Краткий ответ: ${data.answer}`);
    if (Array.isArray(data.results)) {
      for (const r of data.results.slice(0, 5)) {
        if (r.content) parts.push(`${r.title || ''}: ${r.content.slice(0, 400)}`);
        if (r.url) sources.push(`• ${r.title || r.url}\n${r.url}`);
      }
    }
    return {
      context: parts.join('\n').slice(0, 3000),
      sources: sources.slice(0, 4)
    };
  } catch (e) {
    console.error('Tavily TG error:', e.message || e);
    return { context: '', sources: [] };
  }
}

async function getCbrRates() {
  const resp = await fetchWithTimeout('https://www.cbr-xml-daily.ru/daily_json.js', {}, 5000);
  if (!resp.ok) throw new Error(`CBR HTTP ${resp.status}`);
  const data = await resp.json();
  const dateStr = new Date(data.Date).toLocaleDateString('ru-RU');
  const codes = ['USD', 'EUR', 'CNY', 'KZT', 'TRY'];

  const lines = [`Официальные курсы ЦБ РФ на ${dateStr}:\n`];
  for (const code of codes) {
    const v = data.Valute?.[code];
    if (!v) continue;
    const diff = v.Value - v.Previous;
    const sign = diff > 0 ? '+' : '';
    const arrow = diff > 0 ? '▲' : diff < 0 ? '▼' : '•';
    const nominal = v.Nominal > 1 ? ` (за ${v.Nominal} ${code})` : '';
    lines.push(`${arrow} ${code}${nominal}: ${v.Value.toFixed(2)} ₽ (${sign}${diff.toFixed(2)})`);
  }
  return lines.join('\n');
}

async function geocodeCity(rawCity) {
  const base = (rawCity || '').trim();
  if (!base) return null;

  const candidates = [base];
  if (base.length > 4) candidates.push(base.slice(0, -1));
  if (base.length > 5) candidates.push(base.slice(0, -2));

  for (const name of candidates) {
    const geoResp = await fetchWithTimeout(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=1&language=ru&format=json`,
      {},
      5000
    );
    if (!geoResp.ok) continue;
    const geoData = await geoResp.json();
    if (geoData.results?.[0]) return geoData.results[0];
  }
  return null;
}

async function fetchWeatherByCoords(latitude, longitude, label) {
  const wResp = await fetchWithTimeout(
    `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}` +
      `&current=temperature_2m,apparent_temperature,wind_speed_10m,weather_code` +
      `&hourly=temperature_2m,apparent_temperature,precipitation_probability,wind_speed_10m,weather_code` +
      `&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code` +
      `&timezone=auto&forecast_days=3`,
    {},
    5000
  );
  if (!wResp.ok) throw new Error(`Weather HTTP ${wResp.status}`);
  const w = await wResp.json();

  const cur = w.current;
  const curDesc = WEATHER_CODES[cur.weather_code] || 'без особых явлений';
  const curWind = (cur.wind_speed_10m / 3.6).toFixed(1);
  const currentLine = `Сейчас: ${Math.round(cur.temperature_2m)}°C (ощущается как ${Math.round(cur.apparent_temperature)}°C), ${curDesc}, ветер ${curWind} м/с.`;

  const cardLines = [
    `Погода: ${label}`,
    `${currentLine}\n`,
    'Прогноз на 3 дня:'
  ];

  const days = w.daily?.time || [];
  for (let i = 0; i < days.length; i++) {
    const d = new Date(days[i]).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', weekday: 'short' });
    const tMin = Math.round(w.daily.temperature_2m_min[i]);
    const tMax = Math.round(w.daily.temperature_2m_max[i]);
    const rain = w.daily.precipitation_probability_max?.[i] ?? 0;
    const desc = WEATHER_CODES[w.daily.weather_code?.[i]] || '';
    cardLines.push(`• ${d}: от ${tMin}° до ${tMax}°C, ${desc}, осадки ${rain}%`);
  }

  const detailedLines = [
    `Точные метеоданные Open-Meteo для ${label}:`,
    currentLine
  ];

  const hTimes = w.hourly?.time || [];
  const periods = [
    { label: 'ночь (00-05)', from: 0, to: 5 },
    { label: 'утро (06-11)', from: 6, to: 11 },
    { label: 'день (12-17)', from: 12, to: 17 },
    { label: 'вечер (18-23)', from: 18, to: 23 }
  ];

  for (let i = 0; i < days.length; i++) {
    const dayIso = days[i];
    const dayLabel = i === 0 ? 'Сегодня' : i === 1 ? 'Завтра' : 'Послезавтра';
    const partsText = [];

    for (const p of periods) {
      const idxs = [];
      for (let h = 0; h < hTimes.length; h++) {
        if (!hTimes[h].startsWith(dayIso)) continue;
        const hour = parseInt(hTimes[h].slice(11, 13), 10);
        if (hour >= p.from && hour <= p.to) idxs.push(h);
      }
      if (idxs.length === 0) continue;

      const temps = idxs.map((idx) => w.hourly.temperature_2m[idx]);
      const feels = idxs.map((idx) => w.hourly.apparent_temperature[idx]);
      const winds = idxs.map((idx) => w.hourly.wind_speed_10m[idx]);
      const rains = idxs.map((idx) => w.hourly.precipitation_probability?.[idx] ?? 0);
      const midCode = w.hourly.weather_code?.[idxs[Math.floor(idxs.length / 2)]];

      const tMin = Math.round(Math.min(...temps));
      const tMax = Math.round(Math.max(...temps));
      const avgFeel = Math.round(feels.reduce((a, b) => a + b, 0) / feels.length);
      const avgWind = ((winds.reduce((a, b) => a + b, 0) / winds.length) / 3.6).toFixed(1);
      const maxRain = Math.max(...rains);
      const desc = WEATHER_CODES[midCode] || 'без особых явлений';

      partsText.push(
        `${p.label}: ${tMin === tMax ? `${tMin}°C` : `${tMin}…${tMax}°C`} (ощущ. ${avgFeel}°C), ${desc}, ветер ${avgWind} м/с, осадки ${maxRain}%`
      );
    }

    detailedLines.push(`${dayLabel} (${dayIso}): ${partsText.join(' | ')}`);
  }

  return {
    currentLine,
    cardText: cardLines.join('\n'),
    detailedContext: detailedLines.join('\n')
  };
}

async function fetchWeatherBundle(cityName, fallbackToDefault = false) {
  let place = await geocodeCity(cityName || DEFAULT_CITY);
  if (!place && fallbackToDefault && cityName) {
    place = await geocodeCity(DEFAULT_CITY);
  }
  if (!place) return null;

  const label = `${place.name}${place.country ? `, ${place.country}` : ''}`;
  return fetchWeatherByCoords(place.latitude, place.longitude, label);
}

async function getWeather(cityName) {
  const bundle = await fetchWeatherBundle(cityName || DEFAULT_CITY, false);
  if (!bundle) {
    return `Не нашёл город «${cityName}». Проверьте название и попробуйте ещё раз.`;
  }
  return bundle.cardText;
}

// --- Telegram API ---

async function callTelegram(token, method, payload) {
  const resp = await fetchWithTimeout(
    `https://api.telegram.org/bot${token}/${method}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    10000
  );
  if (!resp.ok) {
    console.error(`Telegram ${method} error:`, resp.status, await resp.text());
  }
}

async function sendText(token, chatId, text) {
  const safeText = (text || 'Пустой ответ.').trim();
  for (let i = 0; i < safeText.length; i += 4000) {
    await callTelegram(token, 'sendMessage', {
      chat_id: chatId,
      text: safeText.slice(i, i + 4000),
      disable_web_page_preview: true
    });
  }
}

async function sendVenue(token, chatId, lat, lon, title, address) {
  await callTelegram(token, 'sendVenue', {
    chat_id: chatId,
    latitude: lat,
    longitude: lon,
    title: (title || 'Точка на карте').slice(0, 120),
    address: (address || `${lat.toFixed(5)}, ${lon.toFixed(5)}`).slice(0, 200)
  });
}

async function downloadTelegramFile(token, fileId) {
  const infoResp = await fetchWithTimeout(
    `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`,
    {},
    8000
  );
  if (!infoResp.ok) throw new Error(`getFile failed: ${infoResp.status}`);
  const info = await infoResp.json();
  const filePath = info?.result?.file_path;
  if (!filePath) throw new Error('file_path not found');

  const fileResp = await fetchWithTimeout(`https://api.telegram.org/file/bot${token}/${filePath}`, {}, 15000);
  if (!fileResp.ok) throw new Error(`file download failed: ${fileResp.status}`);
  const buffer = Buffer.from(await fileResp.arrayBuffer());
  return {
    buffer,
    base64: buffer.toString('base64'),
    filePath
  };
}

function getAttachment(msg) {
  if (!msg) return null;

  if (Array.isArray(msg.photo) && msg.photo.length > 0) {
    const largest = msg.photo[msg.photo.length - 1];
    return {
      kind: 'image',
      fileId: largest.file_id,
      fileSize: largest.file_size || 0,
      mimeType: 'image/jpeg',
      fileName: 'photo.jpg'
    };
  }

  if (msg.voice || msg.audio) {
    const audio = msg.voice || msg.audio;
    return {
      kind: 'audio',
      fileId: audio.file_id,
      fileSize: audio.file_size || 0,
      mimeType: audio.mime_type || 'audio/ogg',
      fileName: audio.file_name || 'voice.ogg'
    };
  }

  if (msg.document) {
    const doc = msg.document;
    const mime = (doc.mime_type || '').toLowerCase();
    const name = (doc.file_name || '').toLowerCase();

    if (mime.startsWith('image/') || /\.(jpg|jpeg|png|webp|heic|heif)$/.test(name)) {
      return {
        kind: 'image',
        fileId: doc.file_id,
        fileSize: doc.file_size || 0,
        mimeType: mime.startsWith('image/') ? mime : 'image/jpeg',
        fileName: doc.file_name || 'image.jpg'
      };
    }

    if (mime === 'application/pdf' || name.endsWith('.pdf')) {
      return {
        kind: 'pdf',
        fileId: doc.file_id,
        fileSize: doc.file_size || 0,
        mimeType: 'application/pdf',
        fileName: doc.file_name || 'document.pdf'
      };
    }

    if (
      mime.startsWith('text/') ||
      mime === 'application/json' ||
      mime === 'application/xml' ||
      /\.(txt|csv|json|xml|md|html|htm|js|ts|py|sql|log|ini|yml|yaml)$/.test(name)
    ) {
      return {
        kind: 'text_file',
        fileId: doc.file_id,
        fileSize: doc.file_size || 0,
        mimeType: 'text/plain',
        fileName: doc.file_name || 'file.txt'
      };
    }

    return {
      kind: 'unsupported',
      fileName: doc.file_name || 'файл'
    };
  }

  return null;
}

async function transcribeVoice(base64Audio, mimeType) {
  const result = await ai.models.generateContent({
    model: MODEL,
    contents: [
      { inlineData: { mimeType: mimeType || 'audio/ogg', data: base64Audio } },
      'Точно расшифруй речь из этого голосового сообщения на языке говорящего. Верни только текст расшифровки без пояснений и кавычек.'
    ]
  });
  return (result.text || '').trim();
}

const HELP_TEXT = [
  'Джарвис на связи. Что я умею:',
  '',
  '• Отвечать на любые вопросы (с точным прогнозом погоды и автопоиском в интернете)',
  '• Понимать фото и скриншоты (пришлите фото с подписью или без)',
  '• Разбирать документы PDF, TXT, CSV, JSON, HTML и код (до 10 МБ)',
  '• Понимать голосовые сообщения (и отвечать на них сразу с озвучкой)',
  '• Читать статьи по ссылкам (просто отправьте URL)',
  '• Работать с геопозицией и картами: отправьте точку (скрепка → Геопозиция), а через Reply на неё ищите места рядом (аптека, заправка, кафе, банкомат...)',
  '',
  'Быстрые команды:',
  '/map <адрес или координаты> — показать точку на карте и ссылки',
  '/route Откуда - Куда — расстояние, время и ссылки на маршрут (или Reply на геопозицию + /route Куда)',
  '/voice <вопрос> — ответить текстом и голосом',
  '/say <текст> — озвучить текст (работает и через Reply)',
  '/weather [город] — погода сейчас и на 3 дня',
  '/rate — официальные курсы валют ЦБ РФ',
  '/search <запрос> — поиск в интернете со ссылками',
  '/sum [текст или ссылка] — краткая выжимка (работает и через Reply)',
  '/tr [текст] — переводчик (работает и через Reply)',
  '/deep <вопрос> — подробный глубокий разбор',
  '/id — показать ID этого чата'
].join('\n');

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(200).send('Telegram super-bot webhook is running!');
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    console.error('TELEGRAM_BOT_TOKEN is not set');
    return res.status(200).json({ ok: true });
  }

  const message = req.body?.message;
  if (!message || !message.chat?.id) {
    return res.status(200).json({ ok: true });
  }

  const chatId = message.chat.id;

  const allowedId = (process.env.ALLOWED_CHAT_ID || '').trim();
  if (allowedId && String(chatId) !== allowedId) {
    await sendText(token, chatId, 'Доступ к этому боту ограничен владельцем.');
    return res.status(200).json({ ok: true });
  }

  const replyMsg = message.reply_to_message;
  const replyText = (replyMsg?.text || replyMsg?.caption || '').trim();
  const replyLocation = replyMsg?.location || null;
  let userText = (message.text || message.caption || '').trim();

  let attachment = getAttachment(message);
  let attachmentFromReply = false;
  if (!attachment && replyMsg) {
    const replyAtt = getAttachment(replyMsg);
    if (replyAtt && (replyAtt.kind === 'image' || replyAtt.kind === 'pdf' || replyAtt.kind === 'text_file')) {
      attachment = replyAtt;
      attachmentFromReply = true;
    }
  }

  try {
    // 1. Пользователь прислал свою геопозицию
    if (message.location && !userText) {
      const { latitude: lat, longitude: lon } = message.location;
      await callTelegram(token, 'sendChatAction', { chat_id: chatId, action: 'find_location' });

      const [address, weather] = await Promise.all([
        reverseGeocode(lat, lon),
        fetchWeatherByCoords(lat, lon, 'ваша точка').catch(() => null)
      ]);

      const lines = [
        `Координаты: ${lat.toFixed(6)}, ${lon.toFixed(6)}`,
        address ? `Адрес: ${address}` : 'Адрес: не удалось определить точный адрес',
        weather ? `\nПогода в этой точке:\n${weather.currentLine}` : '',
        `\n${buildPointLinks(lat, lon)}`,
        '\nПодсказка: нажмите «Ответить» на это сообщение с геопозицией и напишите, что найти рядом (например: аптека, заправка, кафе, банкомат) — или /route Куда, чтобы построить маршрут отсюда.'
      ].filter(Boolean);

      await sendText(token, chatId, lines.join('\n'));
      return res.status(200).json({ ok: true });
    }

    if (userText === '/start' || userText === '/help') {
      await sendText(token, chatId, `${HELP_TEXT}\n\nВаш ID чата: ${chatId}`);
      return res.status(200).json({ ok: true });
    }

    if (userText === '/id') {
      await sendText(token, chatId, `Ваш ID чата: ${chatId}`);
      return res.status(200).json({ ok: true });
    }

    // 2. Команда /map <адрес или координаты>
    if (/^\/map\b/i.test(userText)) {
      const query = userText.replace(/^\/map\b/i, '').trim() || replyText;
      if (!query) {
        await sendText(token, chatId, 'Укажите адрес или координаты после /map.\nПример: /map Оренбург, Советская 1\nИли: /map 51.768, 55.097');
        return res.status(200).json({ ok: true });
      }
      await callTelegram(token, 'sendChatAction', { chat_id: chatId, action: 'find_location' });
      const point = await geocodeAddress(query);
      if (!point) {
        await sendText(token, chatId, `Не удалось найти на карте «${query}». Попробуйте уточнить город и улицу.`);
        return res.status(200).json({ ok: true });
      }
      await sendVenue(token, chatId, point.lat, point.lon, point.title, point.address);
      await sendText(
        token,
        chatId,
        `Координаты: ${point.lat.toFixed(6)}, ${point.lon.toFixed(6)}\n${buildPointLinks(point.lat, point.lon)}`
      );
      return res.status(200).json({ ok: true });
    }

    // 3. Команда /route Откуда - Куда (или Reply на геопозицию + /route Куда)
    if (/^\/route\b/i.test(userText)) {
      const arg = userText.replace(/^\/route\b/i, '').trim();
      if (!arg) {
        await sendText(
          token,
          chatId,
          'Укажите маршрут через дефис.\nПример: /route Оренбург - Бузулук\nИли ответьте (Reply) на свою геопозицию: /route Бузулук'
        );
        return res.status(200).json({ ok: true });
      }

      await callTelegram(token, 'sendChatAction', { chat_id: chatId, action: 'find_location' });

      let fromPoint = null;
      let toPoint = null;
      const parts = arg.split(/\s*(?:->|—|–|\s-\s|\s+до\s+)\s*/i).filter(Boolean);

      if (parts.length >= 2) {
        [fromPoint, toPoint] = await Promise.all([
          geocodeAddress(parts[0]),
          geocodeAddress(parts.slice(1).join(' '))
        ]);
      } else if (replyLocation) {
        fromPoint = {
          lat: replyLocation.latitude,
          lon: replyLocation.longitude,
          title: 'Ваша геопозиция',
          address: (await reverseGeocode(replyLocation.latitude, replyLocation.longitude)) || 'Отправленная точка'
        };
        toPoint = await geocodeAddress(arg);
      } else {
        await sendText(
          token,
          chatId,
          'Разделите начальную и конечную точку дефисом с пробелами: /route Оренбург - Самара\nЛибо ответьте командой /route Куда на свою геопозицию.'
        );
        return res.status(200).json({ ok: true });
      }

      if (!fromPoint || !toPoint) {
        await sendText(
          token,
          chatId,
          !fromPoint
            ? 'Не удалось найти начальную точку маршрута. Уточните адрес или город.'
            : 'Не удалось найти конечную точку маршрута. Уточните адрес или город.'
        );
        return res.status(200).json({ ok: true });
      }

      const route = await getDrivingRoute(fromPoint, toPoint).catch(() => null);
      const straightKm = (haversineMeters(fromPoint.lat, fromPoint.lon, toPoint.lat, toPoint.lon) / 1000).toFixed(1);

      const lines = [
        `Маршрут: ${fromPoint.title} → ${toPoint.title}`,
        route
          ? `По дорогам: ${formatDistance(route.distanceMeters)}, в пути ~${formatDuration(route.durationSeconds)} (без учёта пробок)`
          : `По прямой: ${straightKm} км (сервис дорожного расчёта временно недоступен)`,
        `\nОткрыть с учётом пробок:\n${buildRouteLinks(fromPoint.lat, fromPoint.lon, toPoint.lat, toPoint.lon)}`
      ];

      await sendText(token, chatId, lines.join('\n'));
      return res.status(200).json({ ok: true });
    }

    // 4. Поиск мест рядом через Reply на геопозицию
    if (replyLocation && userText && !userText.startsWith('/') && !attachment) {
      await callTelegram(token, 'sendChatAction', { chat_id: chatId, action: 'find_location' });
      const { latitude: lat, longitude: lon } = replyLocation;

      try {
        const { places, radius } = await searchNearbyPlaces(lat, lon, userText);
        if (places.length === 0) {
          await sendText(
            token,
            chatId,
            `В радиусе ${radius / 1000} км по запросу «${userText}» в базе OpenStreetMap ничего не нашлось.\n\nПосмотреть в Яндекс Картах:\nhttps://yandex.ru/maps/?ll=${lon.toFixed(6)},${lat.toFixed(6)}&z=14&text=${encodeURIComponent(userText)}`
          );
          return res.status(200).json({ ok: true });
        }

        const summary = places.map((p, i) => {
          const hrs = p.hours ? ` (${p.hours})` : '';
          return `${i + 1}. ${p.title} — ${formatDistance(p.distance)}\n${p.address}${hrs}`;
        });

        await sendText(token, chatId, `Ближайшее по запросу «${userText}»:\n\n${summary.join('\n\n')}`);

        for (const p of places.slice(0, 3)) {
          await sendVenue(token, chatId, p.lat, p.lon, `${p.title} (${formatDistance(p.distance)})`, p.address);
        }
      } catch (e) {
        console.error('Nearby search error:', e.message || e);
        await sendText(
          token,
          chatId,
          `Сервис поиска OpenStreetMap сейчас перегружен. Вот прямой поиск в Яндекс Картах рядом с точкой:\nhttps://yandex.ru/maps/?ll=${lon.toFixed(6)},${lat.toFixed(6)}&z=14&text=${encodeURIComponent(userText)}`
        );
      }
      return res.status(200).json({ ok: true });
    }

    if (/^\/say\b/i.test(userText)) {
      const textToRead = userText.replace(/^\/say\b/i, '').trim() || replyText;
      if (!textToRead) {
        await sendText(token, chatId, 'Напишите текст после /say или ответьте командой /say на любое сообщение.');
        return res.status(200).json({ ok: true });
      }
      await callTelegram(token, 'sendChatAction', { chat_id: chatId, action: 'upload_voice' });
      try {
        const tts = await synthesizeSpeech(textToRead);
        await sendAudioFile(token, chatId, tts.buffer, tts.fileName, tts.mimeType, 'Озвучка текста');
      } catch (e) {
        console.error('TTS /say error:', e.message || e);
        await sendText(token, chatId, 'Не удалось озвучить текст. Возможно, временный лимит TTS — попробуйте позже.');
      }
      return res.status(200).json({ ok: true });
    }

    if (/^\/rate\b/i.test(userText)) {
      await callTelegram(token, 'sendChatAction', { chat_id: chatId, action: 'typing' });
      const ratesText = await getCbrRates();
      await sendText(token, chatId, ratesText);
      return res.status(200).json({ ok: true });
    }

    if (/^\/weather\b/i.test(userText)) {
      await callTelegram(token, 'sendChatAction', { chat_id: chatId, action: 'typing' });
      const cityArg = userText.replace(/^\/weather\b/i, '').trim();
      const weatherText = await getWeather(cityArg);
      await sendText(token, chatId, weatherText);
      return res.status(200).json({ ok: true });
    }

    if (!userText && !attachment) {
      await sendText(token, chatId, 'Понимаю текст, фото, скриншоты, голосовые, геопозицию, PDF и текстовые файлы. Напишите /help для списка команд.');
      return res.status(200).json({ ok: true });
    }

    if (attachment?.kind === 'unsupported') {
      await sendText(token, chatId, `Формат файла «${attachment.fileName}» пока не поддерживается. Подойдут фото, PDF, TXT, CSV, JSON, HTML или аудио.`);
      return res.status(200).json({ ok: true });
    }

    if (attachment && attachment.fileSize > MAX_FILE_BYTES) {
      await sendText(token, chatId, 'Файл больше 10 МБ — слишком тяжёлый для быстрой обработки. Пришлите файл поменьше.');
      return res.status(200).json({ ok: true });
    }

    await callTelegram(token, 'sendChatAction', { chat_id: chatId, action: 'typing' });

    let wantVoice = false;
    let voicePrefix = '';

    if (attachment?.kind === 'audio') {
      const fileData = await downloadTelegramFile(token, attachment.fileId);
      const transcript = await transcribeVoice(fileData.base64, attachment.mimeType);
      if (!transcript) {
        await sendText(token, chatId, 'Не удалось разобрать голосовое сообщение. Попробуйте записать ещё раз.');
        return res.status(200).json({ ok: true });
      }
      userText = userText ? `${userText}\n${transcript}` : transcript;
      voicePrefix = `Распознано: «${transcript}»\n\n`;
      wantVoice = true;
      attachment = null;
    }

    let mode = 'normal';
    let forceSearch = false;

    if (/^\/voice\b/i.test(userText)) {
      wantVoice = true;
      userText = userText.replace(/^\/voice\b/i, '').trim();
      if (!userText && !attachment && !replyText) {
        await sendText(token, chatId, 'Напишите вопрос после /voice, например: /voice какая сегодня погода в Оренбурге');
        return res.status(200).json({ ok: true });
      }
    } else if (/^\/search\b/i.test(userText)) {
      forceSearch = true;
      userText = userText.replace(/^\/search\b/i, '').trim() || replyText;
      if (!userText) {
        await sendText(token, chatId, 'Укажите запрос после /search, например: /search курс юаня сегодня');
        return res.status(200).json({ ok: true });
      }
    } else if (/^\/sum\b/i.test(userText)) {
      mode = 'summary';
      userText = userText.replace(/^\/sum\b/i, '').trim();
    } else if (/^\/tr\b/i.test(userText)) {
      mode = 'translate';
      userText = userText.replace(/^\/tr\b/i, '').trim();
    } else if (/^\/deep\b/i.test(userText)) {
      mode = 'deep';
      userText = userText.replace(/^\/deep\b/i, '').trim();
    }

    const contentParts = [];
    let fileTextContext = '';

    if (attachment) {
      const fileData = await downloadTelegramFile(token, attachment.fileId);
      if (attachment.kind === 'image' || attachment.kind === 'pdf') {
        contentParts.push({
          inlineData: {
            mimeType: attachment.mimeType,
            data: fileData.base64
          }
        });
      } else if (attachment.kind === 'text_file') {
        fileTextContext = `Содержимое файла ${attachment.fileName}:\n${fileData.buffer.toString('utf8').slice(0, 15000)}\n\n`;
      }
    }

    const url = extractFirstUrl(userText) || (mode === 'summary' ? extractFirstUrl(replyText) : null);
    let urlContext = '';
    if (url && !attachment) {
      const pageText = await fetchPageText(url);
      if (pageText) {
        urlContext = `Текст веб-страницы (${url}):\n${pageText}\n\n`;
      }
    }

    let weatherContext = '';
    if (!attachment && !urlContext && !forceSearch && mode !== 'translate' && mode !== 'summary' && isWeatherQuery(userText)) {
      try {
        const extractedCity = extractCityFromWeatherQuery(userText);
        const bundle = await fetchWeatherBundle(extractedCity || DEFAULT_CITY, true);
        if (bundle) {
          weatherContext = `${bundle.detailedContext}\n\n`;
        }
      } catch (e) {
        console.error('Auto weather error:', e.message || e);
      }
    }

    let webData = { context: '', sources: [] };
    if (
      forceSearch ||
      (!attachment && !urlContext && !weatherContext && mode !== 'translate' && mode !== 'summary' && needsSearch(userText))
    ) {
      webData = await searchWeb(userText);
    }

    const nowText = new Date().toLocaleString('ru-RU', { timeZone: 'Asia/Yekaterinburg' });

    let modeInstruction = 'Отвечай сразу по делу, без приветствий и представлений («Здравствуйте, я Джарвис» писать не нужно).';
    if (mode === 'summary') {
      modeInstruction = 'Сделай чёткую, структурированную выжимку главного по пунктам (3-7 пунктов), без воды и приветствий.';
    } else if (mode === 'translate') {
      modeInstruction = 'Выступи как точный переводчик. Если текст на иностранном языке — переведи его на естественный русский. Если текст на русском — переведи на естественный английский. Верни только перевод без лишних вступлений.';
    } else if (mode === 'deep') {
      modeInstruction = 'Дай глубокий, всесторонний и структурированный разбор: учти нюансы, риски, причинно-следственные связи и практические шаги. Без лишних приветствий.';
    } else if (wantVoice) {
      modeInstruction = 'Отвечай сразу по делу, кратко и живо (2-4 предложения), удобным разговорным языком для озвучивания вслух, без приветствий.';
    }

    const defaultTask = attachment?.kind === 'image'
      ? 'Опиши, что на изображении. Если на нём есть текст, цифры, чек, таблица или ошибка — аккуратно расшифруй и объясни суть.'
      : attachment?.kind === 'pdf' || attachment?.kind === 'text_file'
      ? 'Проанализируй этот документ и кратко изложи его главную суть и ключевые детали.'
      : 'Помоги с этим запросом.';

    const replyBlock = replyText
      ? `Контекст сообщения, на которое отвечает пользователь${attachmentFromReply ? ' (вложение взято из него же)' : ''}:\n${replyText.slice(0, 3000)}\n\n`
      : '';
    const webBlock = webData.context
      ? `Свежие данные из интернета (опирайся на них при ответе):\n${webData.context}\n\n`
      : '';

    const prompt =
      `Тебя зовут Джарвис. Ты продвинутый личный помощник в Telegram. Сейчас ${nowText} (UTC+5). ` +
      `${modeInstruction} Не используй разметку Markdown (звёздочки **, решётки ###, обратные кавычки), оформляй ответ чистым текстом с абзацами и маркерами «•».\n\n` +
      replyBlock +
      fileTextContext +
      urlContext +
      weatherContext +
      webBlock +
      `Запрос пользователя: ${userText || defaultTask}`;

    contentParts.push(prompt);

    const result = await ai.models.generateContent({
      model: MODEL,
      contents: contentParts
    });

    let answer = (result.text || 'Не удалось получить ответ от нейросети.').trim();
    if (forceSearch && webData.sources.length > 0) {
      answer += `\n\nИсточники:\n${webData.sources.join('\n')}`;
    }

    await sendText(token, chatId, `${voicePrefix}${answer}`);

    if (wantVoice) {
      await callTelegram(token, 'sendChatAction', { chat_id: chatId, action: 'upload_voice' });
      try {
        const tts = await synthesizeSpeech(answer);
        await sendAudioFile(token, chatId, tts.buffer, tts.fileName, tts.mimeType, 'Ответ Джарвиса');
      } catch (e) {
        console.error('TTS reply error:', e.message || e);
      }
    }
  } catch (error) {
    console.error('TG handler error:', error.message || error);
    await sendText(token, chatId, 'Произошла ошибка при обработке запроса. Попробуйте ещё раз.');
  }

  return res.status(200).json({ ok: true });
}
