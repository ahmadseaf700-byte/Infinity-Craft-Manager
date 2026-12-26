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

const required = ["DISCORD_TOKEN", "CLIENT_ID", "MC_SERVER_HOST", "FREEMCSERVER_API_KEY"];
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
const CONFIGURED_IDENTIFIER = process.env.FREEMCSERVER_SERVER_IDENTIFIER;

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
  res.writeHead(200, { "content-type": "text/plain" });
  res.end(req.url === "/health" ? "ok" : "Infinity Craft Manager is running.");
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
    signal: AbortSignal.timeout(10000)
  });

  if (!response.ok) {
    const details = await response.text().catch(() => "");
    const error = new Error(`FreeMCServer API returned HTTP ${response.status}`);
    error.status = response.status;
    error.details = details.slice(0, 400);
    throw error;
  }
  if (response.status === 204) return null;
  return response.json();
}

let cachedServerIdentifier = CONFIGURED_IDENTIFIER || null;

async function getPanelServerIdentifier() {
  if (cachedServerIdentifier) return cachedServerIdentifier;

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
    throw new Error("Could not identify the server. Set FREEMCSERVER_SERVER_IDENTIFIER in Environment.");
  }

  cachedServerIdentifier = identifier;
  console.log("FreeMCServer server identifier resolved.");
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

  if (!["start", "status"].includes(name) && !isAdmin(interaction)) {
    return interaction.reply({
      content: "ليس لديك صلاحية استخدام هذا الأمر. هذه الأوامر متاحة لرتبتي Owner وAdmin فقط.",
      ephemeral: true
    });
  }

  // Acknowledge immediately so Discord does not show “The application did not respond”.
  try {
    await interaction.deferReply({ ephemeral: ["start", "stop", "restart", "console"].includes(name) });
  } catch (error) {
    console.error("Could not acknowledge Discord interaction:", error);
    return;
  }

  if (["start", "stop", "restart"].includes(name)) {
    try {
      await interaction.editReply("⏳ جارٍ إرسال طلب التحكم إلى استضافة FreeMCServer...");
      await sendPowerAction(name);
      const messages = {
        start: "🟢 أرسلت طلب تشغيل سيرفر Infinity Craft إلى الاستضافة. انتظر قليلاً ثم استخدم /status للتحقق من دخوله Online.",
        stop: "🛑 أرسلت طلب إيقاف السيرفر إلى الاستضافة.",
        restart: "🔄 أرسلت طلب إعادة تشغيل السيرفر إلى الاستضافة."
      };
      return interaction.editReply(messages[name]);
    } catch (error) {
      console.error(`Power action '${name}' failed:`, error.status || "", error.details || error.message);
      let message = "تعذر تنفيذ الطلب عبر API. راجع سجل Console لمعرفة تفاصيل الخطأ.";
      if (error.status === 401 || error.status === 403) {
        message = "مفتاح API غير صالح أو لا يملك صلاحيات التحكم بالطاقة. تحقق من صلاحيات Client API Key.";
      } else if (error.status === 404) {
        message = "لم يتم العثور على السيرفر أو مسار API غير صحيح. تحقق من Server Identifier.";
      } else if (/Could not identify/.test(error.message)) {
        message = "لم أستطع تحديد السيرفر تلقائياً. نحتاج Server Identifier من لوحة الاستضافة.";
      }
      return interaction.editReply(`❌ ${message}`);
    }
  }

  if (name === "console") {
    return interaction.editReply("أمر الكونسول غير مفعّل حالياً.");
  }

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
        : names.length ? names.join("\n") : "عدد اللاعبين متاح، لكن الاستضافة لا تعرض أسماءهم.";
      return interaction.editReply(`**اللاعبون المتصلون: ${result.players.online}/${result.players.max}**\n${playerText}`);
    }
  } catch (error) {
    console.error(`Minecraft query '${name}' failed:`, error.message);
    return interaction.editReply(
      "🔴 سيرفر Minecraft لا يستجيب حالياً. إذا كان مطفأً فهذا طبيعي؛ شغّله باستخدام /start ثم انتظر حتى يصبح Online."
    );
  }
});

client.login(TOKEN);
