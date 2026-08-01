import asyncio
import logging
import os
import sys
from pathlib import Path

from aiogram import Bot, Dispatcher, html
from aiogram.client.default import DefaultBotProperties
from aiogram.enums import ParseMode
from aiogram.filters import CommandStart
from aiogram.types import Message
from dotenv import load_dotenv


ENV_PATH = Path(__file__).with_name(".env")
load_dotenv(ENV_PATH)

BOT_TOKEN = os.getenv("BOT_TOKEN")

if not BOT_TOKEN:
    raise RuntimeError(
        "BOT_TOKEN is missing. Open bot/.env and add your Telegram bot token."
    )


dispatcher = Dispatcher()


@dispatcher.message(CommandStart())
async def start_handler(message: Message) -> None:
    user_name = (
        message.from_user.full_name
        if message.from_user
        else "there"
    )

    await message.answer(
        f"Hello, {html.bold(user_name)}!\n\n"
        f"Welcome to {html.bold('Project Session Prototype')}.\n\n"
        "This platform will let you turn an ongoing discussion into:\n\n"
        "💬 A temporary casual conversation\n"
        "💼 A structured professional meeting\n\n"
        "Private conversation history will remain protected.\n\n"
        "Development status: Milestone 1 ✅"
    )


async def main() -> None:
    bot = Bot(
        token=BOT_TOKEN,
        default=DefaultBotProperties(
            parse_mode=ParseMode.HTML,
        ),
    )

    bot_information = await bot.get_me()

    logging.info(
        "Connected successfully as @%s",
        bot_information.username,
    )

    await dispatcher.start_polling(bot)


if __name__ == "__main__":
    logging.basicConfig(
        level=logging.INFO,
        stream=sys.stdout,
        format="%(asctime)s | %(levelname)s | %(message)s",
    )

    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        logging.info("Bot stopped by user.")
