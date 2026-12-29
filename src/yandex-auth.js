import { Client } from "@dvxch/yandex-music";

import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// Путь к .env в корне проекта
const envPath = fileURLToPath(new URL("../.env", import.meta.url));

// Обновляем переменную в .env или добавляем её
function setEnvValue(content, key, value) {
  const line = `${key}=${value}`;
  const pattern = new RegExp(`^${key}=.*$`, "m");

  if (pattern.test(content)) {
    return content.replace(pattern, line);
  }

  return `${content}${content.endsWith("\n") ? "" : "\n"}${line}\n`;
}

async function authorizeYandex() {
  const client = new Client({ language: "ru" });

  console.log("Запрашиваю авторизацию Яндекс Музыки...");

  // Запускаем OAuth Device Flow
  const token = await client.deviceAuth((deviceCode) => {
    console.log("\nДля входа выполни следующие действия:");
    console.log("Открой:", deviceCode.verificationUrl);
    console.log("Код подтверждения:", deviceCode.userCode);
    console.log("\nОжидаю подтверждения...");
  });

  if (!token.accessToken) {
    throw new Error("Яндекс не вернул токен доступа.");
  }

  // Читаем существующий .env
  let envContent = await readFile(envPath, "utf8");

  // Сохраняем токены
  envContent = setEnvValue(envContent, "YM_TOKEN", token.accessToken);

  if (token.refreshToken) {
    envContent = setEnvValue(
      envContent,
      "YM_REFRESH_TOKEN",
      token.refreshToken,
    );
  }

  await writeFile(envPath, envContent, "utf8");

  console.log("\nАвторизация прошла успешно!");
  console.log("Токены сохранены в .env");
}

authorizeYandex().catch((error) => {
  console.error("Ошибка авторизации:", error.message);
  process.exitCode = 1;
});
