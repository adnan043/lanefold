// ts-hook plus a stub for `cloudflare:*` modules so the mail templates can be imported in plain node.
import {registerHooks} from 'node:module';
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('cloudflare:')) return {url: 'data:text/javascript,export const env={};export default {};', shortCircuit: true};
    try { return next(specifier, context); } catch (err) {
      if (specifier.startsWith('.') && !/\.[cm]?[jt]s$/.test(specifier)) return next(`${specifier}.ts`, context);
      throw err;
    }
  },
});
