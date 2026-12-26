const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  EmbedBuilder
} = require("discord.js");
const http = require("node:http");

const required = [
  "DISCORD_TOKEN",
  "CLIENT_ID",
  "FMCS_TOKEN",
  "FMCS_USER_ID",
  "FMCS_SERVER_ID",
  "RAPIDAPI_KEY",
  "RAPIDAPI_HOST"
];

for (const key of required) {
  if (!process.env[key]) {
    console.error(`Missing required environment variable: ${key}`);
    process.exit(1);
  }
}

const TOKEN = process.env.DISCORD_TOKEN.trim();
const CLIENT_ID = process.env.CLIENT_ID.trim();
const GUILD_ID = process.env.GUILD_ID?.trim();
const FMCS_TOKEN = process.env.FMCS_TOKEN.trim();
const FMCS_USER_ID = process.env.FMCS_USER_ID.trim();
const FMCS_SERVER_ID = encodeURIComponent(process.env.FMCS_SERVER_ID.trim());
const RAPIDAPI_KEY = process.env.RAPIDAPI_KEY.trim();
const rawRapidApiHost = process.env.RAPIDAPI_HOST.trim();
const RAPIDAPI_HOST = new URL(rawRapidApiHost.includes("://") ? rawRapidApiHost : `https://${rawRapidApiHost}`).host;
const PUBLIC_SERVER_PAGE = `https://freemcserver.net/server/${FMCS_SERVER_ID}`;
const STATUS_CHANNEL_ID = "1586354378980458630";
const STATUS_POLL_INTERVAL_MS = 30_000;

const commands = [
  new SlashCommandBuilder().setName("status").setDescription("عرض حالة سيرفر Infinity Craft"),
  new SlashCommandBuilder().setName("start").setDescription("فتح صفحة تشغيل سيرفر Infinity Craft"),
  new SlashCommandBuilder().setName("info").setDescription("عرض معلومات السيرفر"),
  new SlashCommandBuilder().setName("ip").setDescription("عرض عناوين Java وBedrock"),
  new SlashCommandBuilder().setName("players").setDescription("عرض عدد اللاعبين المتصلين"),
  new SlashCommandBuilder().setName("metrics").setDescription("عرض إحصائيات السيرفر"),
  new SlashCommandBuilder().setName("ping").setDescription("فحص اتصال السيرفر"),
  new SlashCommandBuilder().setName("resources").setDescription("عرض موارد السيرفر"),
  new SlashCommandBuilder().setName("stop").setDescription("إيقاف السيرفر (غير مدعوم عبر API حالياً)"),
  new SlashCommandBuilder().setName("restart").setDescription("إعادة تشغيل السيرفر (غير مدعوم عبر API حالياً)"),
  new SlashCommandBuilder().setName("console").setDescription("الكونسول غير مفعّل حالياً")
].map(command => command.toJSON());

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

const healthServer = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/plain" });
  res.end(req.url === "/health" ? "ok" : "Infinity Craft Manager is running.");
});
healthServer.listen(Number(process.env.SERVER_PORT || process.env.PORT || 3000), "0.0.0.0", () => {
  console.log("Health server is listening.");
});

function isAdmin(interaction) {
  const isServerOwner = interaction.guild?.ownerId === interaction.user.id;
  const hasAdministratorPermission = interaction.memberPermissions?.has("Administrator") ?? false;
  const allowedRoleNames = new Set(["owner", "admin"]);
  const memberRoles = interaction.member?.roles?.cache;
  const hasAllowedRole = memberRoles?.some(role => {
    const normalizedName = role.name
      .normalize("NFKC")
      .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "")
      .trim()
      .toLowerCase();
    return allowedRoleNames.has(normalizedName);
  }) ?? false;
  return isServerOwner || hasAdministratorPermission || hasAllowedRole;
}

async function fmcsRequest(path) {
  const requestUrl = `https://${RAPIDAPI_HOST}${path}`;
  const response = await fetch(requestUrl, {
    method: "GET",
    headers: {
      "X-RapidAPI-Key": RAPIDAPI_KEY,
      "X-RapidAPI-Host": RAPIDAPI_HOST,
      "X-FMCS-Token": FMCS_TOKEN,
      "User-Agent": `FMCS-USER-${FMCS_USER_ID}`
    },
    signal: AbortSignal.timeout(12000)
  });

  const raw = await response.text();
  let payload;
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = { message: raw.slice(0, 300) };
  }

  if (!response.ok) {
    console.error("FMCS request URL:", requestUrl);
    const error = new Error(`FMCS API returned HTTP ${response.status}`);
    error.status = response.status;
    error.apiMessage = String(payload?.message || payload?.error || "").slice(0, 250);
    throw error;
  }
  return payload;
}

async function getServer() {
  const payload = await fmcsRequest(`/v4/server/${FMCS_SERVER_ID}`);
  const server = payload?.server || payload?.data?.server || payload?.data || payload;
  if (!server || typeof server.running !== "boolean") {
    throw new Error("Unexpected Server Details response: missing server.running");
  }
  return server;
}

// Detect offline -> online transitions and announce them in the configured Discord channel.
let lastKnownRunning = null;
let statusCheckInProgress = false;

async function monitorServerStatus() {
  if (statusCheckInProgress) return;
  statusCheckInProgress = true;

  try {
    const server = await getServer();
    const runningNow = server.running;

    // Establish a baseline on startup; don't announce just because the bot restarted.
    if (lastKnownRunning === null) {
      lastKnownRunning = runningNow;
      console.log(`Server monitor initialized. Current state: ${runningNow ? "running" : "offline"}`);
      return;
    }

    if (!lastKnownRunning && runningNow) {
      const channel = await client.channels.fetch(STATUS_CHANNEL_ID);
      if (!channel || !channel.isTextBased() || typeof channel.send !== "function") {
        throw new Error("The configured status channel is unavailable or cannot receive messages.");
      }

      await channel.send("🟢 **سيرفر Infinity Craft اشتغل الآن!**\nالسيرفر أصبح Online ويمكنكم الدخول.");
      console.log("Server startup announcement sent to Discord.");
    }

    lastKnownRunning = runningNow;
  } catch (error) {
    console.error("Server status monitor error:", error.message);
  } finally {
    statusCheckInProgress = false;
  }
}

function getSubdomain(server) {
  const subdomains = Array.isArray(server.subdomains) ? server.subdomains : [];
  const domains = subdomains
    .map(item => item?.fqdn || item?.domain)
    .filter(domain => typeof domain === "string" && domain.trim())
    .map(domain => domain.trim());

  return domains.find(domain => !domain.toLowerCase().endsWith(".fmcs.cloud"))
    || domains[1]
    || domains[0]
    || null;
}

function formatApiError(error) {
  console.error("FMCS API request failed:", error.status || "network", error.message, error.apiMessage || "");
  if (error.status === 401 || error.status === 403) {
    return "رفضت واجهة API الطلب. تحقق من صلاحية FMCS_TOKEN ومفتاح RapidAPI.";
  }
  if (error.status === 404) return "لم يتم العثور على السيرفر بهذا المعرّف (FMCS_SERVER_ID).";
  if (error.status === 429) return "تم تجاوز حد الطلبات في RapidAPI. حاول لاحقاً.";
  return "تعذر جلب بيانات السيرفر من API. راجع Console لمعرفة رمز الخطأ دون مشاركة المفاتيح.";
}

function safeJson(value) {
  const text = JSON.stringify(value, null, 2) || "لا توجد بيانات";
  return text.length > 3500 ? text.slice(0, 3500) + "\n... (تم اختصار النتيجة)" : text;
}

client.once("ready", async () => {
  console.log(`Logged in as ${client.user.tag}`);
  try {
    const rest = new REST({ version: "10" }).setToken(TOKEN);
    const route = GUILD_ID
      ? Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID)
      : Routes.applicationCommands(CLIENT_ID);
    await rest.put(route, { body: commands });
    console.log(GUILD_ID ? "Guild slash commands registered." : "Global slash commands registered.");
  } catch (error) {
    console.error("Could not register slash commands:", error.message);
  }

  await monitorServerStatus();
  setInterval(monitorServerStatus, STATUS_POLL_INTERVAL_MS);
});

client.on("interactionCreate", async interaction => {
  if (!interaction.isChatInputCommand()) return;
  const name = interaction.commandName;

  if (!["status", "start"].includes(name) && !isAdmin(interaction)) {
    return interaction.reply({
      content: "ليس لديك صلاحية استخدام هذا الأمر. هذه الأوامر متاحة لرتبتي Owner وAdmin فقط.",
      ephemeral: true
    });
  }

  try {
    await interaction.deferReply({ ephemeral: ["start", "stop", "restart", "console"].includes(name) });
  } catch (error) {
    console.error("Could not acknowledge Discord interaction:", error.message);
    return;
  }

  if (name === "start") {
    return interaction.editReply(
      `لتشغيل سيرفر Infinity Craft، افتح الصفحة العامة واضغط زر **Start Server**:\n${PUBLIC_SERVER_PAGE}`
    );
  }

  if (name === "stop" || name === "restart") {
    return interaction.editReply(
      "هذه العملية غير متاحة عبر نقاط API التي تم التحقق منها؛ لا أستطيع تنفيذ الإيقاف أو إعادة التشغيل تلقائياً."
    );
  }

  if (name === "console") {
    return interaction.editReply("أمر الكونسول غير مفعّل حالياً.");
  }

  try {
    if (name === "status" || name === "info" || name === "ip" || name === "players") {
      const server = await getServer();
      const online = server.online_players?.online ?? 0;
      const max = server.online_players?.max ?? 0;
      const fqdn = getSubdomain(server);
      const javaAddress = fqdn || server.node?.ip || "غير متاح";
      const javaPort = server.port ?? "غير متاح";
      const bedrockPort = server.bedrock_port ?? "غير متاح";

      if (name === "status") {
        const embed = new EmbedBuilder()
          .setTitle(server.name || "Infinity Craft")
          .setColor(server.running ? 0x35b86b : 0xe05252)
          .addFields(
            { name: "الحالة", value: server.running ? "🟢 Online" : "🔴 Offline", inline: true },
            { name: "السبات", value: server.hibernate ? "مفعّل" : "غير مفعّل", inline: true },
            { name: "اللاعبون", value: `${online}/${max}`, inline: true },
            { name: "Java", value: `${javaAddress}:${javaPort}` },
            { name: "Bedrock Port", value: String(bedrockPort), inline: true }
          )
          .setTimestamp();
        return interaction.editReply({ embeds: [embed] });
      }

      if (name === "players") {
        return interaction.editReply(`👥 اللاعبون المتصلون: **${online}/${max}**`);
      }

      if (name === "ip") {
        return interaction.editReply(
          `**Java:** \`${javaAddress}:${javaPort}\`\n**Bedrock:** \`${javaAddress}:${bedrockPort}\``
        );
      }

      const embed = new EmbedBuilder()
        .setTitle("معلومات Infinity Craft")
        .setColor(0x3498db)
        .addFields(
          { name: "الاسم", value: String(server.name || "غير متاح"), inline: true },
          { name: "الحالة", value: server.running ? "Online" : "Offline", inline: true },
          { name: "العنوان", value: `${javaAddress}:${javaPort}` },
          { name: "اللاعبون", value: `${online}/${max}`, inline: true }
        );
      return interaction.editReply({ embeds: [embed] });
    }

    const endpointByCommand = {
      metrics: "metrics",
      ping: "ping",
      resources: "resources"
    };
    const endpoint = endpointByCommand[name];
    if (endpoint) {
      const payload = await fmcsRequest(`/v4/server/${FMCS_SERVER_ID}/${endpoint}`);
      return interaction.editReply(`**نتيجة ${name}:**\n${safeJson(payload)}`);
    }
  } catch (error) {
    return interaction.editReply(`❌ ${formatApiError(error)}`);
  }
});

client.login(TOKEN);
