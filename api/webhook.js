import { GoogleGenAI } from '@google/genai';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

// Список радиостанций (если какая-то замолчит, достаточно поменять ссылку здесь)
const RADIO_STATIONS = [
  {
    id: 'marusya',
    name: 'Маруся ФМ',
    url: 'https://radio-holding.ru:9000/marusya_default',
    pattern: /(маруся фм|марус[яюи]\s*fm|радио марус[яюи]|(включи|поставь|запусти|давай)\s+(радио\s+)?марус[яюи])/i
  },
  {
    id: 'rusradio',
    name: 'Русское радио',
    url: 'https://rusradio.hostingradio.ru/rusradio96.aacp',
    pattern: /(русское радио|(включи|поставь|запусти|давай)\s+русское)/i
  },
  {
    id: 'vanya',
    name: 'Радио Ваня',
    url: 'https://icecast-radiovanya.cdnvideo.ru/radiovanya',
    pattern: /(радио ван[яюи]|(включи|поставь|запусти|давай)\s+(радио\s+)?ван[яюи])/i
  }
];

function cleanForVoice(text) {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`#~>•]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function needsSearch(text) {
  return /(погод|температур|градус|новост|курс|доллар|евро|биткоин|рубл|цена|стоит|сейчас|сегодня|вчера|завтра|последн|свеж|актуальн|найди|поищи|погугли|в интернете|матч|прогноз|пробки)/i.test(text);
}

async function searchWeb(query) {
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey) return '';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1800);

  try {
    const resp = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        api_key: apiKey,
        query,
        search_depth: 'basic',
        max_results: 3,
        include_answer: true
      }),
      signal: controller.signal
    });

    if (!resp.ok) return '';
    const data = await resp.json();

    const parts = [];
    if (data.answer) parts.push(`Краткий ответ: ${data.answer}`);
    if (Array.isArray(data.results)) {
      for (const r of data.results.slice(0, 3)) {
        if (r.content) parts.push(`${r.title || ''}: ${r.content.slice(0, 250)}`);
      }
    }
    return parts.join('\n').slice(0, 1200);
  } catch (e) {
    console.error('Tavily error:', e.message || e);
    return '';
  } finally {
    clearTimeout(timer);
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(200).send('Webhook is running!');
  }

  const start = Date.now();
  const { request, session, version, state, meta } = req.body || {};
  const prevHistory = Array.isArray(state?.session?.h) ? state.session.h : [];

  // Служебные события от аудиоплеера колонки (чтобы не путать их с речью)
  if (request?.type && request.type.startsWith('AudioPlayer.')) {
    if (request.type === 'AudioPlayer.PlaybackFailed') {
      console.error('AudioPlayer failed:', JSON.stringify(request.error || {}));
    }
    return res.status(200).json({
      response: { end_session: false },
      session_state: { h: prevHistory },
      session,
      version
    });
  }

  const userText = (request?.original_utterance || '').trim();
  const normalized = userText
    .toLowerCase()
    .replace(/[.,!?—-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  try {
    if (!userText || (request?.type === 'SimpleUtterance' && userText.length === 0)) {
      return res.status(200).json({
        response: {
          text: 'Джарвис на связи. Чем могу помочь?',
          end_session: false
        },
        session_state: { h: [] },
        session,
        version
      });
    }

    if (/^(хватит|стоп|выход|пока)$/i.test(normalized)) {
      return res.status(200).json({
        response: { text: 'До связи.', end_session: true },
        session_state: { h: [] },
        session,
        version
      });
    }

    if (/^(эй |привет |алло |слушай )?джарви[сз]( ты тут| ты здесь| отзовись| на связи| слушай)?$/i.test(normalized)) {
      return res.status(200).json({
        response: { text: 'Сейчас, слушаю.', end_session: false },
        session_state: { h: prevHistory },
        session,
        version
      });
    }

    // Остановка радио
    if (/((выключи|останови|убери|стоп|пауза).*(радио|музык|плеер)|^(пауза|выключи радио|останови радио)$)/i.test(normalized)) {
      return res.status(200).json({
        response: {
          text: 'Выключаю радио.',
          end_session: false,
          directives: {
            audio_player: { action: 'Stop' }
          }
        },
        session_state: { h: prevHistory },
        session,
        version
      });
    }

    // Запуск радиостанций
    const station = RADIO_STATIONS.find((s) => s.pattern.test(normalized));
    if (station) {
      if (!meta?.interfaces?.audio_player) {
        return res.status(200).json({
          response: {
            text: `Радио ${station.name} можно включить только на колонке с аудиоплеером.`,
            end_session: false
          },
          session_state: { h: prevHistory },
          session,
          version
        });
      }

      return res.status(200).json({
        response: {
          text: `Включаю ${station.name}.`,
          should_listen: false,
          end_session: false,
          directives: {
            audio_player: {
              action: 'Play',
              item: {
                stream: {
                  url: station.url,
                  offset_ms: 0,
                  token: station.id
                },
                metadata: {
                  title: station.name,
                  sub_title: 'Прямой эфир'
                }
              }
            }
          }
        },
        session_state: { h: prevHistory },
        session,
        version
      });
    }

    let webContext = '';
    if (needsSearch(normalized)) {
      const cleanQuery = userText.replace(/^(эй |привет |алло |слушай )?джарви[сз][, ]*/i, '').trim();
      webContext = await searchWeb(cleanQuery || userText);
    }

    const nowText = new Date().toLocaleString('ru-RU', { timeZone: 'Asia/Yekaterinburg' });
    const historyBlock = prevHistory.length
      ? `Контекст предыдущих реплик:\n${prevHistory.join('\n')}\n\n`
      : '';
    const webBlock = webContext
      ? `Свежие данные из интернета (опирайся на них при ответе):\n${webContext}\n\n`
      : '';

    const prompt =
      `Тебя зовут Джарвис. Ты голосовой помощник в умной колонке. Отвечай кратко, 1-2 предложениями, обычным разговорным текстом без списков, эмодзи и разметки Markdown.\n` +
      historyBlock +
      webBlock +
      `Вопрос пользователя: ${userText}`;

    const remainingMs = Math.max(1200, 3800 - (Date.now() - start));
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('TIMEOUT_EXCEEDED')), remainingMs)
    );

    const aiPromise = ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: prompt
    });

    const result = await Promise.race([aiPromise, timeoutPromise]);
    console.log('OK ms:', Date.now() - start, 'web:', Boolean(webContext));

    const rawAnswer = result.text || 'Не удалось получить ответ от нейросети.';
    const answer = cleanForVoice(rawAnswer).slice(0, 950);

    const nextHistory = [
      ...prevHistory,
      `П: ${userText.slice(0, 100)}`,
      `И: ${answer.slice(0, 140)}`
    ].slice(-4);

    while (
      nextHistory.length > 0 &&
      Buffer.byteLength(JSON.stringify({ h: nextHistory }), 'utf8') > 950
    ) {
      nextHistory.shift();
    }

    return res.status(200).json({
      response: { text: answer, end_session: false },
      session_state: { h: nextHistory },
      session,
      version
    });
  } catch (error) {
    console.error('ERR ms:', Date.now() - start, error.message || error);
    const msg = error.message === 'TIMEOUT_EXCEEDED'
      ? 'Думал слишком долго, повторите вопрос.'
      : 'Произошла ошибка при обращении к нейросети.';

    return res.status(200).json({
      response: { text: msg, end_session: false },
      session_state: { h: prevHistory },
      session,
      version
    });
  }
}
