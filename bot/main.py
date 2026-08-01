import asyncio
import logging
import os
import sys
from pathlib import Path

from aiogram import Bot, Dispatcher, html
from aiogram.client.default import DefaultBotProperties
from aiogram.enums import ParseMode
from aiogram.filters import CommandStart
from aiogram.types import (
    InlineKeyboardButton,
    InlineKeyboardMarkup,
    Message,
    WebAppInfo,
)
from dotenv import load_dotenv


ENV_PATH = Path(__file__).with_name(".env")
load_dotenv(ENV_PATH)

BOT_TOKEN = os.getenv("BOT_TOKEN")
MINIAPP_URL = os.getenv("MINIAPP_URL")

if not BOT_TOKEN:
    raise RuntimeError(
        "BOT_TOKEN is missing. Add it to bot/.env."
    )

if not MINIAPP_URL:
    raise RuntimeError(
        "MINIAPP_URL is missing. Add the deployed HTTPS URL to bot/.env."
    )

if not MINIAPP_URL.startswith("https://"):
    raise RuntimeError(
        "MINIAPP_URL must begin with https://"
    )


dispatcher = Dispatcher()


def build_start_keyboard() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        inline_keyboard=[
            [
                InlineKeyboardButton(
                    text="🚀 Open Project Session",
                    web_app=WebAppInfo(url=MINIAPP_URL),
                )
            ]
        ]
    )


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
        "Turn an ongoing discussion into:\n\n"
        "💬 A temporary casual conversation\n"
        "💼 A structured professional meeting\n\n"
        "Only the context you deliberately share will be visible "
        "to invited participants.\n\n"
        "Press the button below to create a session.",
        reply_markup=build_start_keyboard(),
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

    logging.info(
        "Mini App URL: %s",
        MINIAPP_URL,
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
