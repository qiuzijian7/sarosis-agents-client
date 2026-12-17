/** Bind the original Team menu; the directory policy is owned by its separate nativeDirectory module. */
import { createTeamHeaderModel, installTeamHeader } from './teamHeader.js';

export function installNativeHeader(ctx, { current, activity, apply, open, readProvider }) {
  const model = createTeamHeaderModel({ getSnapshot: () => ({ ...activity.getSnapshot(), owner: current() }), subscribe: activity.subscribe });
  const source = {
    getSnapshot() {
      return Object.assign({}, activity.getSnapshot(), { owner: current() });
    },
    async refresh() {
      const id = current();
      if (!id) {
        throw new Error("\u5F53\u524D\u6CA1\u6709\u9009\u4E2D\u7684\u4E3B\u4F1A\u8BDD\u3002");
      }
      const result = await readProvider({ owner: id });
      if (result && Array.isArray(result.teams) && current() === id) {
        apply(result);
      }
    },
    subscribe(listener) {
      return activity.subscribe(listener);
    },
    async open(route) {
      const result = await open(route.parent, route.child);
      if (result === "cancelled") {
        throw new Error("\u4F1A\u8BDD\u5207\u6362\u5DF2\u53D6\u6D88\u3002");
      }
      if (result === "failed") {
        throw new Error("\u672A\u627E\u5230\u8BE5\u6210\u5458\u4F1A\u8BDD\uFF0C\u8BF7\u56DE\u5230\u56E2\u961F\u5DE5\u4F5C\u53F0\u91CD\u65B0\u9009\u62E9\u3002");
      }
    }
  };
  const disconnect = model.attach(source);
  const slots = { inject: (name, mount) => ctx.effect(() => {
    const dispose = mount.call(ctx.slots, ctx.slots);
    return dispose || (() => {
    });
  }, "agent teams: header menu") };
  const leave = installTeamHeader({ slots: { ...ctx.slots, inject: slots.inject }, effect: (callback) => callback() }, model);
  return { model, stop() { leave(); disconnect(); } };
}