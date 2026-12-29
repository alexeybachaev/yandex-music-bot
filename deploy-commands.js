import "dotenv/config";

import { REST, Routes, SlashCommandBuilder } from "discord.js";

const { DISCORD_TOKEN, CLIENT_ID, GUILD_ID } = process.env;

if (!DISCORD_TOKEN || !CLIENT_ID || !GUILD_ID) {
  throw new Error("Не заполнены переменные в .env");
}

const commands = [
  new SlashCommandBuilder()
    .setName("ping")
    .setDescription("Проверить работоспособность бота"),

  new SlashCommandBuilder()
    .setName("join")
    .setDescription("Подключить бота к голосовому каналу"),

  new SlashCommandBuilder()
    .setName("leave")
    .setDescription("Отключить бота от голосового канала"),

  new SlashCommandBuilder()
    .setName("play")
    .setDescription("Воспроизвести тестовый MP3-файл"),
  new SlashCommandBuilder()
    .setName("pause")
    .setDescription("Поставить музыку на паузу"),

  new SlashCommandBuilder()
    .setName("resume")
    .setDescription("Продолжить воспроизведение"),

  new SlashCommandBuilder()
    .setName("stop")
    .setDescription("Остановить воспроизведение"),

  new SlashCommandBuilder()
    .setName("skip")
    .setDescription("Пропустить текущий трек"),

  new SlashCommandBuilder()
    .setName("queue")
    .setDescription("Показать очередь треков"),

  new SlashCommandBuilder()
    .setName("nowplaying")
    .setDescription("Показать текущий трек"),

  new SlashCommandBuilder()
    .setName("remove")
    .setDescription("Удалить трек из очереди")
    .addIntegerOption((option) =>
      option
        .setName("position")
        .setDescription("Номер трека в очереди")
        .setRequired(true)
        .setMinValue(1),
    ),

  new SlashCommandBuilder()
    .setName("shuffle")
    .setDescription("Перемешать очередь треков"),

  new SlashCommandBuilder()
    .setName("loop")
    .setDescription("Настроить повтор воспроизведения")
    .addStringOption((option) =>
      option
        .setName("mode")
        .setDescription("Выбери режим повтора")
        .setRequired(true)
        .addChoices(
          { name: "Выключен", value: "off" },
          { name: "Повтор трека", value: "track" },
          { name: "Повтор очереди", value: "queue" },
        ),
    ),

  new SlashCommandBuilder()
    .setName("volume")
    .setDescription("Изменить громкость музыки")
    .addIntegerOption((option) =>
      option
        .setName("percent")
        .setDescription("Громкость от 0 до 100")
        .setRequired(true)
        .setMinValue(0)
        .setMaxValue(100),
    ),
    
  new SlashCommandBuilder()
    .setName("search")
    .setDescription("Найти музыку в Яндекс Музыке")
    .addStringOption((option) =>
      option
        .setName("query")
        .setDescription("Название песни или исполнитель")
        .setRequired(true),
    ),
].map((command) => command.toJSON());

const rest = new REST({ version: "10" }).setToken(DISCORD_TOKEN);

try {
  console.log("Регистрирую команды...");

  const data = await rest.put(
    Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID),
    { body: commands },
  );

  console.log(`Успешно зарегистрировано команд: ${data.length}`);
} catch (error) {
  console.error("Ошибка регистрации команд:", error);
  process.exitCode = 1;
}
