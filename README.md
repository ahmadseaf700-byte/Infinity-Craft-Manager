# Infinity Craft Manager

Discord bot for monitoring the Infinity Craft Minecraft Java server.

## Render setup

- Runtime: Node
- Build command: `npm install`
- Start command: `npm start`

Add these environment variables in Render (never commit real secrets):

- `DISCORD_TOKEN`: Discord bot token
- `CLIENT_ID`: Discord application ID
- `GUILD_ID`: Discord server ID (optional; enables faster guild command updates)
- `MC_SERVER_HOST`: Minecraft server hostname
- `MC_SERVER_PORT`: Minecraft server port (usually 25565)
- `ADMIN_USER_IDS`: comma-separated Discord user IDs allowed to use admin commands

## Commands

- `/status`: public server status
- `/players`: public online player list
- `/start`, `/stop`, `/restart`, `/console`: admin-gated placeholders until a supported FreeMcServer control API is verified.

The bot does not store credentials for the hosting panel and does not attempt to automate its login.
