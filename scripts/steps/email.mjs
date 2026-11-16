export async function run(ctx) {
  const prior = ctx.config.emailTesting === true;

  if (ctx.flags.yes || !process.stdin.isTTY) {
    ctx.config.emailTesting = prior;
    ctx.note(
      prior
        ? 'local email testing stays on (from a previous run).'
        : 'local email testing off (the default) — neither Mailpit nor the mail mock runs.'
    );
    return;
  }

  ctx.print('Off by default — enable this only if you are testing email flows.');
  ctx.print('When on, every email the stack sends lands in Mailpit at');
  ctx.print('http://localhost:8025 instead of being delivered.');
  ctx.print('');

  const enable = await ctx.confirm('Enable local email testing?', { defaultYes: prior });
  ctx.config.emailTesting = enable;
  ctx.note(
    enable
      ? 'local email testing on — Mailpit and the mail mock start with the stack (Tilt: mailpit, mail-mock).'
      : 'local email testing off — start the mailpit and mail-mock resources from the Tilt UI when you need them.'
  );
}
