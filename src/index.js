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

const required = ["DISCORD_TOKEN", "CLIENT_ID", "MC_SERVER_HOST"];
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

const commands = [
  new SlashCommandBuilder().setName("status").setDescription("Show Minecraft server status"),
  new SlashCommandBuilder().setName("players").setDescription("Show online players"),
  new SlashCommandBuilder().setName("start").setDescription("Get the public link to start the Minecraft server"),
  new SlashCommandBuilder().setName("stop").setDescription("Stop the Minecraft server (admin only)"),
  new SlashCommandBuilder().setName("restart").setDescription("Restart the Minecraft server (admin only)"),
  new SlashCommandBuilder().setName("console").setDescription("Server console is not configured yet (admin only)")
].map(command => command.toJSON());

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

// Lightweight health endpoint for the hosting provider.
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

  // Only the Owner and Admin roles grant access to restricted commands.
  // Supports the exact role names (with emojis) and names without emojis.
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

  // Only /start and /status are public. All other commands require admin access.
  if (!["start", "status"].includes(name) && !isAdmin(interaction)) {
    return interaction.reply({ content: "ليس لديك صلاحية استخدام هذا الأمر.", ephemeral: true });
  }

  if (name === "start") {
    return interaction.reply({
      content: "لتشغيل سيرفر Infinity Craft، افتح الصفحة العامة واضغط على زر Start Server:\nhttps://freemcserver.net/server/2245643",
      ephemeral: true
    });
  }

  if (["stop", "restart", "console"].includes(name)) {
    return interaction.reply({
      content: "تم التحقق من صلاحيتك، لكن التحكم المباشر بهذا الأمر غير متاح حالياً لأن FreeMcServer لم يوفّر واجهة API موثوقة للتشغيل والإيقاف. استخدم لوحة الاستضافة للتحكم بالسيرفر.",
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
      const text = result.players.online === 0
        ? "لا يوجد لاعبون متصلون حالياً."
        : names.length
          ? names.join("\n")
          : "عدد اللاعبين متاح، لكن الاستضافة لا تعرض أسماءهم.";
      return interaction.editReply(`**اللاعبون المتصلون: ${result.players.online}/${result.players.max}**\n${text}`);
    }
  } catch (error) {
    return interaction.editReply("🔴 السيرفر غير متاح حالياً أو لم أستطع الوصول إليه. قد يكون متوقفاً أو أن العنوان/المنفذ غير صحيح.");
  }
});

client.login(TOKEN);
