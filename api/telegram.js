import { GoogleGenAI } from '@google/genai';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const MODEL = 'gemini-3.5-flash-lite';
const TTS_MODEL = 'gemini-3.8-flash-lite-tts';
const TTS_VOICE = 'Charon'; // Мужской спокойный голос (можно поменять на Puck, Fenrir, Kore)
const DEFAULT_CITY = 'Оренбург';
const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 МБ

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

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function needsSearch(text) {
  return /(погод|температур|градус|новост|курс|доллар|евро|биткоин|рубл|цена|стоит|сейчас|сегодня|вчера|завтра|последн|свеж|актуальн|найди|поищи|погугли|в интернете|матч|прогноз|пробки|закон|ставка цб)/i.test(text);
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

  // Если модель вернула сырой PCM без WAV-заголовка, аккуратно дописываем RIFF-заголовок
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
          query,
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

async function getWeather(cityName) {
  const city = (cityName || DEFAULT_CITY).trim();
  const geoResp = await fetchWithTimeout(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=ru&format=json`,
    {},
    5000
  );
  if (!geoResp.ok) throw new Error(`Geo HTTP ${geoResp.status}`);
  const geoData = await geoResp.json();
  const place = geoData.results?.[0];
  if (!place) return `Не нашёл город «${city}». Проверьте название и попробуйте ещё раз.`;

  const wResp = await fetchWithTimeout(
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}` +
      `&current=temperature_2m,apparent_temperature,wind_speed_10m,weather_code` +
      `&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code` +
      `&timezone=auto&forecast_days=3`,
    {},
    5000
  );
  if (!wResp.ok) throw new Error(`Weather HTTP ${wResp.status}`);
  const w = await wResp.json();

  const cur = w.current;
  const curDesc = WEATHER_CODES[cur.weather_code] || 'без особых явлений';
  const windMs = (cur.wind_speed_10m / 3.6).toFixed(1);

  const lines = [
    `Погода: ${place.name}${place.country ? `, ${place.country}` : ''}`,
    `Сейчас: ${Math.round(cur.temperature_2m)}°C (ощущается как ${Math.round(cur.apparent_temperature)}°C), ${curDesc}, ветер ${windMs} м/с.\n`,
    'Прогноз на 3 дня:'
  ];

  const days = w.daily?.time || [];
  for (let i = 0; i < days.length; i++) {
    const d = new Date(days[i]).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', weekday: 'short' });
    const tMin = Math.round(w.daily.temperature_2m_min[i]);
    const tMax = Math.round(w.daily.temperature_2m_max[i]);
    const rain = w.daily.precipitation_probability_max?.[i] ?? 0;
    const desc = WEATHER_CODES[w.daily.weather_code?.[i]] || '';
    lines.push(`• ${d}: от ${tMin}° до ${tMax}°C, ${desc}, осадки ${rain}%`);
  }

  return lines.join('\n');
}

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
  '• Отвечать на любые вопросы (с автопоиском свежих данных в интернете)',
  '• Понимать фото и скриншоты (пришлите фото с подписью или без)',
  '• Разбирать документы PDF, TXT, CSV, JSON, HTML и код (до 10 МБ)',
  '• Понимать голосовые сообщения (и отвечать на них сразу с озвучкой)',
  '• Читать статьи по ссылкам (просто отправьте URL)',
  '• Понимать контекст через «Ответить» (Reply) на любое сообщение или фото',
  '',
  'Быстрые команды:',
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

  // Опциональная защита: если в Vercel задать ALLOWED_CHAT_ID, бот будет отвечать только вам
  const allowedId = (process.env.ALLOWED_CHAT_ID || '').trim();
  if (allowedId && String(chatId) !== allowedId) {
    await sendText(token, chatId, 'Доступ к этому боту ограничен владельцем.');
    return res.status(200).json({ ok: true });
  }

  const replyMsg = message.reply_to_message;
  const replyText = (replyMsg?.text || replyMsg?.caption || '').trim();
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
    if (userText === '/start' || userText === '/help') {
      await sendText(token, chatId, `${HELP_TEXT}\n\nВаш ID чата: ${chatId}`);
      return res.status(200).json({ ok: true });
    }

    if (userText === '/id') {
      await sendText(token, chatId, `Ваш ID чата: ${chatId}`);
      return res.status(200).json({ ok: true });
    }

    // Команда /say — прямая озвучка текста или сообщения из Reply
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
      await sendText(token, chatId, 'Понимаю текст, фото, скриншоты, голосовые, PDF и текстовые файлы. Напишите /help для списка команд.');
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

    // Если пришло голосовое — расшифровываем и включаем голосовой ответ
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

    // Разбор спецкоманд (/voice, /search, /sum, /tr, /deep)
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

    let webData = { context: '', sources: [] };
    if (forceSearch || (!attachment && !urlContext && mode !== 'translate' && mode !== 'summary' && needsSearch(userText))) {
      webData = await searchWeb(userText);
    }

    const nowText = new Date().toLocaleString('ru-RU', { timeZone: 'Asia/Yekaterinburg' });

    let modeInstruction = 'Отвечай по делу, ясно, точно и грамотно.';
    if (mode === 'summary') {
      modeInstruction = 'Сделай чёткую, структурированную выжимку главного по пунктам (3-7 пунктов), без воды.';
    } else if (mode === 'translate') {
      modeInstruction = 'Выступи как точный переводчик. Если текст на иностранном языке — переведи его на естественный русский. Если текст на русском — переведи на естественный английский. Верни только перевод без лишних вступлений.';
    } else if (mode === 'deep') {
      modeInstruction = 'Дай глубокий, всесторонний и структурированный разбор: учти нюансы, риски, причинно-следственные связи и практические шаги.';
    } else if (wantVoice) {
      modeInstruction = 'Отвечай кратко и живо (2-4 предложения), удобным разговорным языком для озвучивания вслух.';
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
