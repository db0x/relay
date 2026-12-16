// Manage accounts - meant for the host, not for the browser:
//
//   docker exec circle users add oma          (Docker)
//   node server/users.js add oma              (without)
//   docker exec circle node server/users.js list
//   docker exec circle node server/users.js del oma
//   docker exec circle node server/users.js passwd oma
//   docker exec circle node server/users.js name oma Oma
//   docker exec circle node server/users.js mail oma oma@example.org
//   docker exec circle users instance "Familie Müller"
//
// It cannot do more, and it is not supposed to. New accounts get a random
// first password that has to be changed on the first sign-in - after that
// only the member knows it.
import {
  addUser, deleteUser, listUsers, resetPassword, setPassword, setNick, getUser, displayName, normalizeName, setEmail, userFile,
  checkPassword, MIN_PASSWORD
} from './userstore.js';
import { setInstanceName, getInstanceName, MAX_NAME } from './instance.js';
import { readFileSync } from 'node:fs';
import { registerLocale, setLocale, t } from '../shared/i18n.js';

for (const code of ['de', 'en']) {
  registerLocale(code, JSON.parse(readFileSync(new URL(`../client/i18n/${code}.json`, import.meta.url), 'utf8')));
}
// Language of the environment the tool runs in - CIRCLE_LANG overrides it.
setLocale(String(process.env.CIRCLE_LANG || process.env.LC_ALL || process.env.LANG || 'en').slice(0, 2).toLowerCase());

const [command, name, ...rest] = process.argv.slice(2);
const extra = rest[0];
// How the tool is called here - in the Docker image the `users` shortcut sets it.
const CMD = process.env.CIRCLE_CMD || 'node server/users.js';

try {
  await run(command, name, extra);
} catch (e) {
  // Complaints travel as keys; anything else is a real error.
  console.error(/^[a-z]+\.[A-Za-z.]+$/.test(e.message) ? t(e.message, { user: name, n: MIN_PASSWORD }) : e.message);
  process.exit(1);
}


async function run(command, name, extra) {
  const need = () => { if (!name) throw new Error('auth.cli.needName'); };
  switch (command) {
    case 'add': {
      need();
      const r = await addUser(name, extra);
      console.log(t('auth.cli.added', { user: r.display }));
      if (r.generated) {
        console.log(t('auth.cli.password', { password: r.password }));
        console.log(t('auth.cli.passwordHint'));
      } else {
        console.log(t('auth.cli.mustChangeHint'));
      }
      break;
    }
    case 'del': case 'delete': case 'rm': {
      need();
      // The chats go with it: a running server notices within seconds, a
      // stopped one on its next start. Only the server writes chats.json.
      if (!deleteUser(name)) throw new Error('auth.cli.unknown');
      console.log(t('auth.cli.deleted', { user: name.toLowerCase() }));
      console.log(t('auth.cli.deletedHint'));
      break;
    }
    case 'passwd': case 'reset': {
      need();
      if (extra) {
        const problem = checkPassword(extra, name);
        if (problem) throw new Error(problem);
        await setPassword(name, extra, { mustChange: true });
        console.log(t('auth.cli.reset', { user: name.toLowerCase() }));
        console.log(t('auth.cli.mustChangeHint'));
      } else {
        const r = await resetPassword(name);
        console.log(t('auth.cli.reset', { user: r.name }));
        console.log(t('auth.cli.password', { password: r.password }));
        console.log(t('auth.cli.passwordHint'));
      }
      console.log(t('auth.cli.keyHint'));
      break;
    }
    case 'name': {
      // The name the others see. Several words need no quotes; none takes
      // it back to the account name.
      need();
      if (!getUser(name)) throw new Error('auth.cli.unknown');
      const nick = setNick(name, rest.join(' '));
      const key = normalizeName(name);
      console.log(t(nick ? 'auth.cli.renamed' : 'auth.cli.nameCleared', { user: key, display: displayName(key, getUser(key)) }));
      break;
    }
    case 'mail': case 'email': {
      need();
      const mail = setEmail(name, extra);
      console.log(t(mail ? 'auth.cli.mailSet' : 'auth.cli.mailCleared', { user: name.toLowerCase(), email: mail }));
      break;
    }
    case 'instance': {
      // The name of the whole instance - window title, sign-in page, home
      // screen. Several words need no quotes; none takes it back to "circle".
      const stored = setInstanceName([name, ...rest].filter(Boolean).join(' '));
      console.log(stored ? t('auth.cli.instanceSet', { name: stored }) : t('auth.cli.instanceCleared'));
      if (stored) console.log(t('auth.cli.instanceHint', { n: MAX_NAME }));
      break;
    }
    case 'list': case 'ls': {
      const instance = getInstanceName();
      if (instance) console.log(t('auth.cli.instanceIs', { name: instance }));
      const users = listUsers();
      if (!users.length) { console.log(t('auth.cli.none', { cmd: CMD })); break; }
      console.log(t('auth.cli.listHead', { count: users.length, file: userFile() }));
      const width = Math.max(...users.map(u => u.name.length));
      for (const u of users) {
        const mark = [u.email, u.mustChange && t('auth.cli.mustChange')].filter(Boolean).join(', ');
        console.log(`  ${u.handle}  ${u.name.padEnd(width)}  ${(u.created || '').slice(0, 10)}  ${u.display !== u.name ? `"${u.display}"  ` : ''}${mark}`);
      }
      break;
    }
    case 'help': case '--help': case '-h': case undefined:
      console.log(t('auth.cli.usage', { file: userFile(), n: MIN_PASSWORD, cmd: CMD }));
      break;
    default:
      console.error(t('auth.cli.badCommand', { cmd: command }));
      console.error(t('auth.cli.usage', { file: userFile(), n: MIN_PASSWORD, cmd: CMD }));
      process.exit(1);
  }
}
