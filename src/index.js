import "dotenv/config";

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  Client,
  Events,
  GatewayIntentBits,
  ActionRowBuilder,
  StringSelectMenuBuilder,
} from "discord.js";

import {
  joinVoiceChannel,
  getVoiceConnection,
  entersState,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
} from "@discordjs/voice";

import { initializeYandexClient, getYandexTrackStream } from "./yandex.js";

const token = process.env.DISCORD_TOKEN;

if (!token) {
  throw new Error("Не найден DISCORD_TOKEN в .env");
}

// Определяем путь к тестовому MP3-файлу
const currentFile = fileURLToPath(import.meta.url);
const currentDir = dirname(currentFile);

const testTrackPath = join(currentDir, "..", "audio", "test.mp3");

// Отдельный аудиоплеер для каждого сервера
const audioPlayers = new Map();

// Отдельная очередь треков для каждого сервера
const queues = new Map();

const currentTracks = new Map();

// Результаты поисковых запросов для Discord-меню
const pendingYandexSearches = new Map();

// Выбранные треки Яндекс Музыки по серверам
const selectedYandexTracks = new Map();

// Получаем очередь сервера или создаём новую
function getQueue(guildId) {
  let queue = queues.get(guildId);

  if (!queue) {
    queue = [];
    queues.set(guildId, queue);
  }

  return queue;
}

// Отслеживаем серверы, на которых начинается запуск трека
const startingTracks = new Set();

// Запуск композиции из Яндекс Музыки через HTTP
async function startYandexTrack(guildId, player, track) {
  startingTracks.add(guildId);

  try {
    // Получаем свежую прямую ссылку
    const stream = await getYandexTrackStream(track.yandexTrack);

    // Создаём аудиоресурс непосредственно из HTTP-ссылки
    const resource = createAudioResource(stream.url);

    // Запоминаем текущую композицию
    currentTracks.set(guildId, track);

    // Запускаем воспроизведение
    player.play(resource);

    console.log(
      `Запущен поток: ${track.title} (${stream.codec}, ${stream.bitrateInKbps} kbps)`,
    );
  } finally {
    startingTracks.delete(guildId);
  }
}

function getAudioPlayer(guildId) {
  let player = audioPlayers.get(guildId);

  if (!player) {
    player = createAudioPlayer();

    player.on("error", (error) => {
      console.error("Ошибка аудиоплеера:", error);
    });

    player.on(AudioPlayerStatus.Playing, () => {
      console.log("Началось воспроизведение!");
    });

    // Когда текущий трек закончился
    player.on(AudioPlayerStatus.Idle, () => {
      const queue = getQueue(guildId);

      // Удаляем информацию о закончившемся треке
      currentTracks.delete(guildId);

      if (queue.length === 0) {
        console.log("Очередь закончилась.");
        return;
      }

      // Забираем следующий трек
      const nextTrack = queue.shift();

      // Получаем новую ссылку и запускаем следующий трек
      startYandexTrack(guildId, player, nextTrack).catch((error) => {
        console.error("Ошибка запуска следующего трека:", error);

        // Возвращаем трек в начало очереди
        queue.unshift(nextTrack);
      });
    });

    audioPlayers.set(guildId, player);
  }

  return player;
}

// Создаём Discord-клиент
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

// Успешный запуск
client.once(Events.ClientReady, (readyClient) => {
  console.log(`Бот запущен: ${readyClient.user.tag}`);
  console.log("Ожидаю команды...");
});

client.on(Events.InteractionCreate, async (interaction) => {
  // Обрабатываем выбор композиции из меню
  if (
    interaction.isStringSelectMenu() &&
    interaction.customId.startsWith("ym-track-select:")
  ) {
    try {
      const [, ownerId, searchId] = interaction.customId.split(":");

      // Проверяем, кто вызвал поиск
      if (interaction.user.id !== ownerId) {
        await interaction.reply({
          content: "Это меню поиска другого пользователя.",
          ephemeral: true,
        });
        return;
      }

      // Получаем результаты поиска
      const searchData = pendingYandexSearches.get(searchId);

      if (!searchData) {
        await interaction.reply({
          content: "Результаты устарели. Выполни /search ещё раз.",
          ephemeral: true,
        });
        return;
      }

      // Получаем выбранную композицию
      const selectedIndex = Number(interaction.values[0]);
      const selectedTrack = searchData.tracks[selectedIndex];

      if (!selectedTrack) {
        await interaction.reply({
          content: "Не удалось найти выбранную композицию.",
          ephemeral: true,
        });
        return;
      }
      // Подтверждаем выбор Discord
      await interaction.deferUpdate();

      // Получаем ID сервера
      const guildId = searchData.guildId;

      // Получаем название исполнителей
      const artists = selectedTrack.artists
        ?.map((artist) => artist.name)
        .join(", ");

      // Получаем очередь сервера
      const queue = getQueue(guildId);

      // Добавляем композицию в очередь
      queue.push({
        title: selectedTrack.title,
        artists: artists || "Неизвестный исполнитель",
        yandexTrack: selectedTrack,
        yandexTrackId: String(selectedTrack.id),
      });

      // Удаляем использованные результаты поиска
      clearTimeout(searchData.timeout);
      pendingYandexSearches.delete(searchId);

      // Обновляем сообщение Discord
      await interaction.editReply({
        content:
          `Добавлено в очередь: **${selectedTrack.title}** — ${artists || "Неизвестный исполнитель"}\n\n` +
          `Ожидают воспроизведения: ${queue.length}`,
        components: [],
      });
    } catch (error) {
      console.error("Ошибка выбора композиции:", error);

      if (interaction.replied || interaction.deferred) {
        await interaction.followUp({
          content: "Не удалось обработать выбор композиции.",
          ephemeral: true,
        });
      } else {
        await interaction.reply({
          content: "Не удалось обработать выбор композиции.",
          ephemeral: true,
        });
      }
    }

    return;
  }

  if (!interaction.isChatInputCommand()) return;

  try {
    // Поиск музыки в Яндекс Музыке
    if (interaction.commandName === "search") {
      if (!interaction.guildId) {
        await interaction.reply("Команда доступна только на сервере.");
        return;
      }

      const query = interaction.options.getString("query", true);

      await interaction.deferReply({ ephemeral: true });

      // Получаем клиент Яндекс Музыки
      const client = await initializeYandexClient();

      // Выполняем общий поиск
      const result = await client.search(query);

      if (!result) {
        await interaction.editReply("Ничего не найдено.");
        return;
      }

      const best = result.best;
      const searchTracks = result.tracks?.results ?? [];

      let tracks = [];
      let heading = `Результаты поиска: ${query}`;

      // Если лучшее совпадение — исполнитель
      if (best?.type === "artist" && best.result?.id != null) {
        const artistResult = await client.artistsTracks(best.result.id, 0, 20);

        tracks = artistResult?.tracks ?? [];

        heading = `Треки исполнителя: ${best.result.name}`;
      }

      // Если лучшее совпадение — композиция
      else if (best?.type === "track" && best.result?.id != null) {
        const bestTrack = best.result;

        const artistIds = new Set(
          (bestTrack.artists ?? [])
            .map((artist) => String(artist.id))
            .filter((id) => id !== "undefined"),
        );

        const artistNames = new Set(
          (bestTrack.artists ?? []).map((artist) =>
            artist.name?.trim().toLowerCase(),
          ),
        );

        // Оставляем композиции с теми же исполнителями
        const relatedTracks = searchTracks.filter((track) =>
          (track.artists ?? []).some(
            (artist) =>
              (artist.id != null && artistIds.has(String(artist.id))) ||
              (artist.name &&
                artistNames.has(artist.name.trim().toLowerCase())),
          ),
        );

        tracks = [bestTrack, ...relatedTracks];

        heading = `Лучшее совпадение: ${bestTrack.title}`;
      } else {
        tracks = searchTracks;
      }

      // Если точные результаты пустые, используем общую выдачу
      if (tracks.length === 0) {
        tracks = searchTracks;
      }

      // Убираем повторяющиеся композиции
      const seenTracks = new Set();

      tracks = tracks
        .filter((track) => {
          const key =
            track.id != null
              ? String(track.id)
              : `${track.title}|${track.artists?.map((artist) => artist.name).join(",")}`;

          if (seenTracks.has(key)) return false;

          seenTracks.add(key);
          return true;
        })
        .slice(0, 5);

      if (tracks.length === 0) {
        await interaction.editReply("Ничего не найдено.");
        return;
      }

      // Создаём уникальный ID поиска
      const searchId = interaction.id;

      // Автоматически удаляем результаты через 5 минут
      const timeout = setTimeout(
        () => {
          pendingYandexSearches.delete(searchId);
        },
        5 * 60 * 1000,
      );

      timeout.unref?.();

      // Сохраняем результаты поиска
      pendingYandexSearches.set(searchId, {
        userId: interaction.user.id,
        guildId: interaction.guildId,
        tracks,
        timeout,
      });

      // Создаём варианты выбора
      const options = tracks.map((track, index) => {
        const artists = track.artists?.map((artist) => artist.name).join(", ");

        return {
          label: `${index + 1}. ${track.title || "Без названия"}`.slice(0, 100),
          description: (artists || "Неизвестный исполнитель").slice(0, 100),
          value: String(index),
        };
      });

      // Создаём выпадающее меню
      const selectMenu = new StringSelectMenuBuilder()
        .setCustomId(`ym-track-select:${interaction.user.id}:${searchId}`)
        .setPlaceholder("Выбери композицию")
        .addOptions(options);

      const row = new ActionRowBuilder().addComponents(selectMenu);

      await interaction.editReply({
        content: `**${heading}**\n\nВыбери нужную композицию в меню ниже:`,
        components: [row],
        allowedMentions: { parse: [] },
      });

      return;
    }

    // Проверка связи
    if (interaction.commandName === "ping") {
      await interaction.reply(`Pong! Задержка: ${client.ws.ping} мс`);
      return;
    }

    // Подключение к голосовому каналу
    if (interaction.commandName === "join") {
      if (!interaction.guild) {
        await interaction.reply("Команда доступна только на сервере.");
        return;
      }

      // Получаем голосовое состояние пользователя
      const voiceState = interaction.guild.voiceStates.cache.get(
        interaction.user.id,
      );

      const channel = voiceState?.channel;

      // Проверяем, находится ли пользователь в голосовом канале
      if (!channel) {
        await interaction.reply("Сначала зайди в голосовой канал!");
        return;
      }

      // Даём Discord время на подключение
      await interaction.deferReply();

      let connection;

      try {
        connection = joinVoiceChannel({
          channelId: channel.id,
          guildId: channel.guild.id,
          adapterCreator: channel.guild.voiceAdapterCreator,
          selfDeaf: true,
        });

        // Ждём подтверждения подключения
        await entersState(connection, VoiceConnectionStatus.Ready, 20_000);

        const player = getAudioPlayer(interaction.guildId);
        connection.subscribe(player);

        await interaction.editReply(
          `Подключился к голосовому каналу **${channel.name}**!`,
        );
      } catch (error) {
        console.error("Ошибка подключения к голосовому каналу:", error);

        connection?.destroy();

        await interaction.editReply(
          "Не удалось подключиться к голосовому каналу.",
        );
      }

      return;
    }

    // Воспроизведение музыки из Яндекс Музыки
    if (interaction.commandName === "play") {
      if (!interaction.guildId) {
        await interaction.reply("Команда доступна только на сервере.");
        return;
      }

      // Получаем голосовой канал пользователя
      const voiceState = interaction.guild.voiceStates.cache.get(
        interaction.user.id,
      );

      const channel = voiceState?.channel;

      if (!channel) {
        await interaction.reply("Сначала зайди в голосовой канал!");
        return;
      }

      // Получаем очередь сервера
      const queue = getQueue(interaction.guildId);

      if (queue.length === 0) {
        await interaction.reply(
          "Очередь пуста. Сначала найди музыку через /search.",
        );
        return;
      }

      await interaction.deferReply();

      // Проверяем существующее подключение
      let connection = getVoiceConnection(interaction.guildId);

      if (connection && connection.joinConfig.channelId !== channel.id) {
        await interaction.editReply(
          "Я уже подключён к другому голосовому каналу. Сначала используй /leave.",
        );
        return;
      }

      // Автоматическое подключение
      if (!connection) {
        connection = joinVoiceChannel({
          channelId: channel.id,
          guildId: channel.guild.id,
          adapterCreator: channel.guild.voiceAdapterCreator,
          selfDeaf: true,
        });
      }

      // Ждём готовности соединения
      await entersState(connection, VoiceConnectionStatus.Ready, 10_000);

      // Получаем аудиоплеер
      const player = getAudioPlayer(interaction.guildId);

      connection.subscribe(player);

      // Если плеер свободен и трек не запускается — начинаем воспроизведение
      if (
        player.state.status === AudioPlayerStatus.Idle &&
        !startingTracks.has(interaction.guildId)
      ) {
        const nextTrack = queue.shift();

        if (!nextTrack) {
          await interaction.editReply("Очередь пуста.");
          return;
        }

        try {
          await startYandexTrack(interaction.guildId, player, nextTrack);

          // Ждём фактического начала воспроизведения
          await entersState(player, AudioPlayerStatus.Playing, 15_000);

          await interaction.editReply(
            `Сейчас играет: **${nextTrack.title}** — ${nextTrack.artists}`,
          );
        } catch (error) {
          queue.unshift(nextTrack);
          throw error;
        }
      } else {
        await interaction.editReply(
          `Добавил в очередь. Ожидают: ${queue.length}`,
        );
      }

      return;
    }

    // Пропуск текущего трека
    if (interaction.commandName === "skip") {
      const player = audioPlayers.get(interaction.guildId);

      // Проверяем, играет ли сейчас музыка
      if (!player || player.state.status === AudioPlayerStatus.Idle) {
        await interaction.reply("Сейчас нечего пропускать.");
        return;
      }

      const queue = getQueue(interaction.guildId);
      const nextTrack = queue[0];

      // Останавливаем текущий трек.
      // Событие Idle автоматически запустит следующий.
      player.stop();

      if (nextTrack) {
        await interaction.reply(
          `Пропустил текущий трек. Следующий: **${nextTrack.title}**`,
        );
      } else {
        await interaction.reply("Трек пропущен. Очередь пуста.");
      }

      return;
    }

    // Просмотр очереди
    if (interaction.commandName === "queue") {
      const queue = getQueue(interaction.guildId);

      if (queue.length === 0) {
        await interaction.reply("Очередь пуста.");
        return;
      }

      const trackList = queue
        .map((track, index) => `${index + 1}. ${track.title}`)
        .join("\n");

      await interaction.reply(
        `**Ожидают воспроизведения (${queue.length}):**\n${trackList}`,
      );

      return;
    }

    // Удаление трека из очереди
    if (interaction.commandName === "remove") {
      const queue = getQueue(interaction.guildId);
      const position = interaction.options.getInteger("position");

      if (queue.length === 0) {
        await interaction.reply("Очередь пуста.");
        return;
      }

      if (position > queue.length) {
        await interaction.reply(`В очереди только ${queue.length} трек(ов).`);
        return;
      }

      const [removedTrack] = queue.splice(position - 1, 1);

      await interaction.reply(`Удалил из очереди: **${removedTrack.title}**`);

      return;
    }

    // Удаление трека из очереди
    if (interaction.commandName === "remove") {
      const queue = getQueue(interaction.guildId);

      // Получаем номер трека от пользователя
      const position = interaction.options.getInteger("position");

      if (queue.length === 0) {
        await interaction.reply("Очередь пуста.");
        return;
      }

      // Проверяем существование указанной позиции
      if (position > queue.length) {
        await interaction.reply(`В очереди только ${queue.length} трек(ов).`);
        return;
      }

      // Удаляем выбранный трек
      const [removedTrack] = queue.splice(position - 1, 1);

      await interaction.reply(`Удалил из очереди: **${removedTrack.title}**`);

      return;
    }

    // Перемешивание очереди
    if (interaction.commandName === "shuffle") {
      const queue = getQueue(interaction.guildId);

      // Проверяем количество ожидающих треков
      if (queue.length < 2) {
        await interaction.reply(
          "Для перемешивания нужно минимум два трека в очереди.",
        );
        return;
      }

      // Перемешиваем очередь
      for (let i = queue.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));

        [queue[i], queue[j]] = [queue[j], queue[i]];
      }

      await interaction.reply(`Очередь перемешана! Треков: ${queue.length}.`);

      return;
    }

    // Удаление трека из очереди
    if (interaction.commandName === "remove") {
      const queue = getQueue(interaction.guildId);

      // Получаем номер трека, указанный пользователем
      const position = interaction.options.getInteger("position");

      if (queue.length === 0) {
        await interaction.reply("Очередь пуста.");
        return;
      }

      // Проверяем, существует ли трек с таким номером
      if (position > queue.length) {
        await interaction.reply(`В очереди только ${queue.length} трек(ов).`);
        return;
      }

      // Удаляем трек из массива
      const [removedTrack] = queue.splice(position - 1, 1);

      await interaction.reply(`Удалил из очереди: **${removedTrack.title}**`);

      return;
    }

    // Информация о текущем треке
    if (interaction.commandName === "nowplaying") {
      const currentTrack = currentTracks.get(interaction.guildId);

      if (!currentTrack) {
        await interaction.reply("Сейчас ничего не воспроизводится.");
        return;
      }

      await interaction.reply(`Сейчас играет: **${currentTrack.title}**`);

      return;
    }

    // Пауза
    if (interaction.commandName === "pause") {
      const player = audioPlayers.get(interaction.guildId);

      if (!player || player.state.status !== AudioPlayerStatus.Playing) {
        await interaction.reply("Сейчас музыка не воспроизводится.");
        return;
      }

      player.pause();

      await interaction.reply("Музыка на паузе.");
      return;
    }

    // Продолжение воспроизведения
    if (interaction.commandName === "resume") {
      const player = audioPlayers.get(interaction.guildId);

      if (!player || player.state.status !== AudioPlayerStatus.Paused) {
        await interaction.reply("Музыка сейчас не на паузе.");
        return;
      }

      player.unpause();

      await interaction.reply("Продолжаю воспроизведение!");
      return;
    }

    // Остановка воспроизведения
    if (interaction.commandName === "stop") {
      const player = audioPlayers.get(interaction.guildId);

      if (!player || player.state.status === AudioPlayerStatus.Idle) {
        await interaction.reply("Сейчас музыка не воспроизводится.");
        return;
      }

      // Очищаем очередь
      const queue = getQueue(interaction.guildId);
      queue.length = 0;

      // Останавливаем воспроизведение
      player.stop();

      await interaction.reply("Воспроизведение остановлено, очередь очищена.");
      return;
    }

    // Отключение от голосового канала
    if (interaction.commandName === "leave") {
      if (!interaction.guildId) {
        await interaction.reply("Команда доступна только на сервере.");
        return;
      }

      const connection = getVoiceConnection(interaction.guildId);

      if (!connection) {
        await interaction.reply("Я сейчас не подключён к голосовому каналу.");
        return;
      }

      // Очищаем очередь сервера
      const queue = getQueue(interaction.guildId);
      queue.length = 0;

      const player = audioPlayers.get(interaction.guildId);

      if (player) {
        player.stop();
        audioPlayers.delete(interaction.guildId);
      }

      connection.destroy();

      await interaction.reply("Отключился от голосового канала!");

      return;
    }
  } catch (error) {
    console.error("Ошибка обработки команды:", error);

    if (interaction.deferred) {
      await interaction.editReply("Произошла ошибка.");
    } else if (!interaction.replied) {
      await interaction.reply("Произошла ошибка.");
    }
  }
});

client.on("error", (error) => {
  console.error("Ошибка Discord:", error);
});

client.login(token).catch((error) => {
  console.error("Не удалось подключить бота:", error);
  process.exitCode = 1;
});
