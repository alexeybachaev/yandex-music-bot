import "dotenv/config";

import { Client } from "@dvxch/yandex-music";

import { mkdir, stat, unlink, readFile, writeFile } from "node:fs/promises";

import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Получаем OAuth-токен из .env
const token = process.env.YM_TOKEN;

if (!token) {
  throw new Error("Не найден YM_TOKEN в .env");
}

// Храним актуальный refresh token
let refreshToken = process.env.YM_REFRESH_TOKEN;

// Путь к .env
const envPath = fileURLToPath(new URL("../.env", import.meta.url));

// Обновление или добавление переменной в .env
function updateEnvValue(content, key, value) {
  const line = `${key}=${value}`;
  const pattern = new RegExp(`^${key}=.*$`, "m");

  if (pattern.test(content)) {
    return content.replace(pattern, line);
  }

  return `${content}${content.endsWith("\n") ? "" : "\n"}${line}\n`;
}

// Сохраняем новые токены
async function saveYandexTokens(accessToken, newRefreshToken) {
  let content = await readFile(envPath, "utf8");

  content = updateEnvValue(content, "YM_TOKEN", accessToken);
  content = updateEnvValue(content, "YM_REFRESH_TOKEN", newRefreshToken);

  await writeFile(envPath, content, "utf8");

  process.env.YM_TOKEN = accessToken;
  process.env.YM_REFRESH_TOKEN = newRefreshToken;
}

export const yandexClient = new Client({
  token,
  language: "ru",

  // Автоматическое обновление токена при HTTP 401
  onUnauthorized: async () => {
    if (!refreshToken) {
      throw new Error("Не найден YM_REFRESH_TOKEN.");
    }

    console.log("Токен Яндекс Музыки истёк. Обновляю...");

    const refreshed = await yandexClient.refreshAccessToken(refreshToken);

    if (!refreshed.accessToken) {
      throw new Error("Яндекс не вернул новый access token.");
    }

    refreshToken = refreshed.refreshToken ?? refreshToken;

    await saveYandexTokens(refreshed.accessToken, refreshToken);

    console.log("Токен Яндекс Музыки успешно обновлён!");

    return refreshed.accessToken;
  },
});

// Сохраняем процесс инициализации клиента
let initializationPromise;

export function initializeYandexClient() {
  if (!initializationPromise) {
    initializationPromise = yandexClient
      .init()
      .then(() => {
        console.log("Подключение к Яндекс Музыке успешно!");
        return yandexClient;
      })
      .catch((error) => {
        initializationPromise = null;
        throw error;
      });
  }

  return initializationPromise;
}

// Папка для аудиофайлов Яндекс Музыки
const projectRoot = fileURLToPath(new URL("../", import.meta.url));

const yandexAudioDir = join(projectRoot, "audio", "yandex");

// Получаем аудиофайл композиции
export async function downloadYandexTrack(track) {
  if (!track || !track.id) {
    throw new Error("Некорректный объект трека.");
  }

  if (typeof track.getDownloadInfo !== "function") {
    throw new Error("У трека отсутствует метод получения аудио.");
  }

  // Получаем доступные варианты аудио
  const variants = await track.getDownloadInfo();

  // Исключаем неполные превью
  const fullVariants = variants.filter(
    (variant) => variant && variant.preview !== true && variant.codec,
  );

  if (fullVariants.length === 0) {
    throw new Error("Нет доступного полноформатного аудио.");
  }

  // Предпочитаем MP3, затем выбираем максимальный битрейт
  const mp3Variants = fullVariants.filter(
    (variant) => variant.codec.toLowerCase() === "mp3",
  );

  const candidates = mp3Variants.length > 0 ? mp3Variants : fullVariants;

  const [bestVariant] = [...candidates].sort(
    (a, b) => (b.bitrateInKbps ?? 0) - (a.bitrateInKbps ?? 0),
  );

  // Создаём папку, если её ещё нет
  await mkdir(yandexAudioDir, { recursive: true });

  // Формируем безопасное имя файла
  const trackId =
    typeof track.trackId === "function" ? track.trackId() : track.id;

  const safeTrackId = String(trackId).replace(/[^a-zA-Z0-9_-]/g, "_");

  const extension = bestVariant.codec.toLowerCase().replace(/[^a-z0-9]/g, "");

  const filePath = join(yandexAudioDir, `${safeTrackId}.${extension}`);

  // Проверяем, не скачивали ли мы этот трек раньше
  try {
    const file = await stat(filePath);

    if (file.isFile() && file.size > 0) {
      console.log(`Файл уже существует: ${track.title}`);

      return {
        title: track.title,
        filePath,
        codec: bestVariant.codec,
        bitrateInKbps: bestVariant.bitrateInKbps,
      };
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }

  // Скачиваем аудиофайл
  try {
    await bestVariant.download(filePath);

    const file = await stat(filePath);

    if (file.size === 0) {
      throw new Error("Скачанный файл пустой.");
    }
  } catch (error) {
    await unlink(filePath).catch(() => {});

    throw new Error(
      `Не удалось получить аудио "${track.title}": ${error.message}`,
    );
  }

  console.log(`Аудиофайл сохранён: ${track.title}`);

  return {
    title: track.title,
    filePath,
    codec: bestVariant.codec,
    bitrateInKbps: bestVariant.bitrateInKbps,
  };
}

// Получаем прямую HTTP-ссылку на аудио без скачивания файла
export async function getYandexTrackStream(track) {
  if (!track || !track.id) {
    throw new Error("Некорректный объект трека.");
  }

  // Получаем варианты аудио
  const variants = await track.getDownloadInfo();

  // Исключаем превью и неподходящие варианты
  const availableVariants = variants.filter(
    (variant) =>
      variant.preview !== true &&
      variant.codec &&
      typeof variant.getDirectLink === "function",
  );

  if (availableVariants.length === 0) {
    throw new Error("Нет доступного аудиопотока.");
  }

  // Предпочитаем MP3
  const mp3Variants = availableVariants.filter(
    (variant) => variant.codec.toLowerCase() === "mp3",
  );

  const candidates = mp3Variants.length > 0 ? mp3Variants : availableVariants;

  // Выбираем вариант с максимальным битрейтом
  const [bestVariant] = [...candidates].sort(
    (a, b) => (b.bitrateInKbps ?? 0) - (a.bitrateInKbps ?? 0),
  );

  // Получаем временную HTTP-ссылку
  const url = await bestVariant.getDirectLink();

  return {
    url,
    codec: bestVariant.codec,
    bitrateInKbps: bestVariant.bitrateInKbps,
  };
}
