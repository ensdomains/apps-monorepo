declare const logger: { readonly info: (message: string) => void }

// A Telegram message is text a user reads.
export const renewed = (name: string) => `✅ **Domain Renewed**\n\n${name}`
export const button = { text: '🔗 Verify Account' }

// A log call in the same module is still developer log text.
logger.info('sent ✅') // expect: no-emoji
