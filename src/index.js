const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  EmbedBuilder
} = require("discord.js");
const { status } = require("minecraft-server-util");
const http = require("node:http");

const required = [
  "DISCORD_TOKEN",
  "CLIENT_ID",
  "MC_SERVER_HOST",
  "FREEMCSERVER_API_KEY"
];
for (const key of required) {
  if (!process.env[key]) {
    console.error(`Missing required environment variable: ${key}`);
    process.exit(1);
  }
}

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const GUILD_ID = process.env.GUILD_ID;
const HOST = process.env.MC_SERVER_HOST;
const PORT = Number(process.env.MC_SERVER_PORT || 25565);
const PANEL_URL = "https://panel.freemcserver.net";
const PANEL_SERVER_NUMBER = "2245643";
const PANEL_API_KEY = process.env.FREEMCSERVER_API_KEY;

const commands = [
  new SlashCommandBuilder().setName("status").setDescription("Show Minecraft server status"),
  new SlashCommandBuilder().setName("players").setDescription("Show online players"),
  new SlashCommandBuilder().setName("start").setDescription("Start the Minecraft server"),
  new SlashCommandBuilder().setName("stop").setDescription("Stop the Minecraft server (admin only)"),
  new SlashCommandBuilder().setName("restart").setDescription("Restart the Minecraft server (admin only)"),
  new SlashCommandBuilder().setName("console").setDescription("Server console is not configured yet (admin only)")
].map(command => command.toJSON());

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

const healthServer = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "text/plain" });
    return res.end("ok");
  }
  res.writeHead(200, { "content-type": "text/plain" });
  res.end("Infinity Craft Manager is running.");
});
healthServer.listen(Number(process.env.PORT || 3000), "0.0.0.0", () => {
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

async function panelRequest(path, options = {}) {
  const response = await fetch(`${PANEL_URL}${path}`, {
    ...options,
    headers: {
      Accept: "Application/vnd.pterodactyl.v1+json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${PANEL_API_KEY}`,
      ...(options.headers || {})
    },
    signal: AbortSignal.timeout(12000)
  });

  if (!response.ok) {
    const details = await response.text().catch(() => "");
    const error = new Error(`Panel API returned HTTP ${response.status}`);
    error.status = response.status;
    error.details = details.slice(0, 500);
    throw error;
  }

  if (response.status === 204) return null;
  return response.json();
}

let cachedServerIdentifier = null;

async function getPanelServerIdentifier() {
  if (cachedServerIdentifier) return cachedServerIdentifier;

  // Find the server by its panel number or configured game port.
  const result = await panelRequest("/api/client?include=allocations");
  const servers = result?.data || [];
  const matchingServer = servers.find(item => {
    const attributes = item.attributes || {};
    const name = String(attributes.name || "");
    const allocations = attributes.relationships?.allocations?.data || [];
    const portMatches = allocations.some(allocation =>
      Number(allocation.attributes?.port) === PORT
    );
    return name.includes(PANEL_SERVER_NUMBER) || portMatches;
  });

  const selectedServer = matchingServer || (servers.length === 1 ? servers[0] : null);
  const identifier = selectedServer?.attributes?.identifier;

  if (!identifier) {
    throw new Error(
      "Could not identify the FreeMCServer server. Check that the API key has access to it, or set the server identifier."
    );
  }

  cachedServerIdentifier = identifier;
  console.log("FreeMCServer API connected; server identifier resolved.");
  return identifier;
}

async function sendPowerAction(signal) {
  const identifier = await getPanelServerIdentifier();
  await panelRequest(`/api/client/servers/${encodeURIComponent(identifier)}/power`, {
    method: "POST",
    body: JSON.stringify({ signal })
  });
}

async function getServerStatus() {
  return status(HOST, PORT, { timeout: 6000 });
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
    console.error("Could not register slash commands:", error);
  }
});

client.on("interactionCreate", async interaction => {
  if (!interaction.isChatInputCommand()) return;
  const name = interaction.commandName;

  // /start and /status are public; every other command is restricted.
  if (!["start", "status"].includes(name) && !isAdmin(interaction)) {
    return interaction.reply({
      content: "ليس لديك صلاحية استخدام هذا الأمر. هذه الأوامر متاحة لرتبتي Owner وAdmin فقط.",
      ephemeral: true
    });
  }

  if (["start", "stop", "restart"].includes(name)) {
    await interaction.deferReply({ ephemeral: true });
    try {
      await sendPowerAction(name);
      const messages = {
        start: "🟢 تم إرسال طلب تشغيل سيرفر Infinity Craft بنجاح.",
        stop: "🛑 تم إرسال طلب إيقاف السيرفر بنجاح.",
        restart: "🔄 تم إرسال طلب إعادة تشغيل السيرفر بنجاح."
      };
      return interaction.editReply(messages[name]);
    } catch (error) {
      console.error(`Power action '${name}' failed:`, error.status || "", error.details || error.message);
      let message = "تعذر تنفيذ الأمر عبر API. تأكد من صلاحية المفتاح وإمكانية الوصول للسيرفر.";
      if (error.status === 401 || error.status === 403) {
        message = "مفتاح API غير صالح أو لا يملك صلاحية التحكم بالسيرفر. أنشئ Client API Key بصلاحيات الطاقة (start/stop/restart).";
      } else if (error.status === 404) {
        message = "لم أتمكن من العثور على السيرفر في لوحة FreeMCServer باستخدام هذا المفتاح.";
      }
      return interaction.editReply(`❌ ${message}`);
    }
  }

  if (name === "console") {
    return interaction.reply({
      content: "أمر الكونسول غير مفعّل حالياً.",
      ephemeral: true
    });
  }

  await interaction.deferReply();
  try {
    const result = await getServerStatus();
    if (name === "status") {
      const embed = new EmbedBuilder()
        .setTitle("Infinity Craft")
        .setColor(0x35b86b)
        .addFields(
          { name: "الحالة", value: "🟢 Online", inline: true },
          { name: "اللاعبون", value: `${result.players.online}/${result.players.max}`, inline: true },
          { name: "العنوان", value: `${HOST}:${PORT}` }
        )
        .setTimestamp();
      return interaction.editReply({ embeds: [embed] });
    }

    if (name === "players") {
      const sample = result.players.sample || [];
      const names = sample.map(player => player.name).filter(Boolean);
      const playerText = result.players.online === 0
        ? "لا يوجد لاعبون متصلون حالياً."
        : names.length
          ? names.join("\n")
          : "عدد اللاعبين متاح، لكن الاستضافة لا تعرض أسماءهم.";
      return interaction.editReply(
        `**اللاعبون المتصلون: ${result.players.online}/${result.players.max}**\n${playerText}`
      );
    }
  } catch (error) {
    return interaction.editReply(
      "🔴 السيرفر غير متاح حالياً أو لم أستطع الوصول إليه. قد يكون متوقفاً أو أن العنوان/المنفذ غير صحيح."
    );
  }
});

client.login(TOKEN);
