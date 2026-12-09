// Candy Guard groups. On mainnet the machine is created LOCKED (start date far ahead), with an
// "admin" group so we can do a real test mint first. launch.mjs opens it for everyone.
import { some, sol, dateTime, publicKey } from '@metaplex-foundation/umi';
export const LOCKED_UNTIL = '2099-01-01T00:00:00Z';
export function groupsFor(cfg, admin, bot, startAt, withAdmin = !!startAt) {
  const start = startAt ? { startDate: some({ date: dateTime(startAt) }) } : {};
  const groups = [
    { label: 'public', guards: { ...start, solPayment: some({ lamports: sol(cfg.priceSol), destination: publicKey(cfg.treasury) }) } },
    { label: 'bot', guards: { ...start, thirdPartySigner: some({ signerKey: publicKey(bot.publicKey ?? bot) }) } },
  ];
  if (withAdmin) groups.push({ label: 'admin', guards: { addressGate: some({ address: publicKey(admin.publicKey ?? admin) }) } });
  return groups;
}
