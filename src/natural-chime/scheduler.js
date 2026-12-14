import { earlyTarget, mergeDueEvents, nextBoundary, clockLabel } from './time.js';
import { periodMinutes } from './model.js';

export function createScheduler({ coordinator, output, getChime, onStatus = () => {}, environment = globalThis, timings = {} }) {
  const now = timings.now || (() => Date.now());
  const setTimer = timings.setTimeout || environment.setTimeout?.bind(environment) || setTimeout;
  const clearTimer = timings.clearTimeout || environment.clearTimeout?.bind(environment) || clearTimeout;
  const setIntervalFn = timings.setInterval || environment.setInterval?.bind(environment) || setInterval;
  const clearIntervalFn = timings.clearInterval || environment.clearInterval?.bind(environment) || clearInterval;
  const slots = new Map(); const timers = new Map();
  let watchdog = null; let destroyed = false; let statusMessage = '';

  function eligible(slotId) {
    const slot = getChime()?.slots?.find(item => item.slotId === slotId);
    return Boolean(slot?.enabled && !slot.paused);
  }
  function clearTimers() { for (const id of timers.values()) clearTimer(id); timers.clear(); }
  const inFlight = new Set();
  const maxDelay = 1500;
  function running(status) {
    return !destroyed && status.leader && status.runIntent === 'running' && status.visible && status.audioUnlocked && !status.invalidated;
  }
  function slotEvents() {
    const values = [];
    for (const [slotId, scheduled] of slots) {
      if (!eligible(slotId)) continue;
      values.push({ kind: 'main', targetAt: scheduled.boundaryAt, boundaryAt: scheduled.boundaryAt, slotId });
      if (scheduled.earlyAt !== null) values.push({ kind: 'early', targetAt: scheduled.earlyAt, boundaryAt: scheduled.boundaryAt, earlySeconds: scheduled.earlySeconds, slotId });
    }
    return values;
  }
  function rescheduleSlot(slot) {
    const current = now(); const boundaryAt = nextBoundary(periodMinutes(slot), current);
    const earlyAt = earlyTarget(boundaryAt, slot.earlySeconds, current);
    slots.set(slot.slotId, { boundaryAt, earlyAt, earlySeconds: slot.earlySeconds, periodMinutes: periodMinutes(slot) });
  }
  function scheduleAll() {
    if (!running(coordinator.getStatus())) { clearTimers(); slots.clear(); return; }
    const current = now();
    let missed = false;
    const chime = getChime();
    const allowed = new Set((chime?.slots || []).filter(slot => slot.enabled && !slot.paused).map(slot => slot.slotId));
    for (const slotId of [...slots.keys()]) if (!allowed.has(slotId)) slots.delete(slotId);
    for (const slot of chime?.slots || []) {
      if (!allowed.has(slot.slotId)) continue;
      const prior = slots.get(slot.slotId);
      const sameSettings = prior && prior.periodMinutes === periodMinutes(slot) && prior.earlySeconds === slot.earlySeconds;
      // A focus or watchdog task may run just before an already-queued alarm.
      if (!sameSettings) rescheduleSlot(slot);
      else if (current - prior.boundaryAt > maxDelay) {
        missed = true;
        rescheduleSlot(slot);
      } else if (prior.earlyAt !== null && current - prior.earlyAt > maxDelay) {
        prior.earlyAt = null;
      }
    }
    if (missed) {
      statusMessage = '页面延迟，已跳过过期报时。请核对当前周期。';
      onStatus(statusMessage);
    }
    recompute();
  }
  function recompute() {
    clearTimers();
    if (!running(coordinator.getStatus())) return;
    const events = mergeDueEvents(slotEvents());
    for (const event of events) {
      const key = `${event.kind}:${event.targetSecond}`;
      if (inFlight.has(key)) continue;
      const id = setTimer(() => {
        if (timers.get(key) !== id) return;
        timers.delete(key);
        return fire(key, event);
      }, Math.max(0, event.targetAt - now()));
      timers.set(key, id);
    }
    if (!watchdog) watchdog = setIntervalFn(() => {
      if (!coordinator.getStatus().leader) { clearIntervalFn(watchdog); watchdog = null; return; }
      scheduleAll();
    }, 10_000);
  }
  async function fire(key, event) {
    if (inFlight.has(key)) return;
    const targets = new Map(event.slotIds.map(id => [id, slots.get(id)]));
    const matches = id => {
      const slot = slots.get(id);
      return slot && slot === targets.get(id) && eligible(id) &&
        (event.kind === 'main' ? slot.boundaryAt : slot.earlyAt) === event.targetAt;
    };
    const canStillOutput = async () => {
      if (!running(coordinator.getStatus()) || !(await coordinator.canOutput())) return false;
      const current = now();
      return running(coordinator.getStatus()) && current >= event.targetAt && current - event.targetAt <= maxDelay &&
        (event.kind === 'main' || current < event.boundaryAt) && event.slotIds.some(matches);
    };
    inFlight.add(key);
    try {
      if (!(await canStillOutput())) return;
      const result = await output.announce(event.kind, event.boundaryAt, event.earlySeconds || 0, getChime(), clockLabel, canStillOutput);
      statusMessage = [result.sound.reason, result.speech.message, result.notification.message].filter(Boolean).join(' ');
      onStatus(statusMessage, result);
    } catch {
      statusMessage = '本次报时未能确认，请检查声音并试听。';
      onStatus(statusMessage);
    } finally {
      inFlight.delete(key);
      const current = now();
      if (current >= event.targetAt && current - event.targetAt <= maxDelay) {
        // Consume the whole merged second, including early notices suppressed by a main.
        for (const slot of slots.values()) if (slot.earlyAt === event.targetAt) slot.earlyAt = null;
        if (event.kind === 'main') for (const id of event.slotIds) {
          if (matches(id)) rescheduleSlot(getChime().slots.find(item => item.slotId === id));
        }
      }
      scheduleAll();
    }
  }
  const unsubscribe = coordinator.subscribe(status => {
    if (!running(status)) {
      clearTimers(); slots.clear();
      if (watchdog) { clearIntervalFn(watchdog); watchdog = null; }
    } else scheduleAll();
  });

  return {
    update(changedSlotId = null) {
      if (!coordinator.getStatus().leader) return;
      if (changedSlotId) {
        const slot = getChime()?.slots?.find(item => item.slotId === changedSlotId);
        if (slot?.enabled && !slot.paused) rescheduleSlot(slot); else slots.delete(changedSlotId);
        scheduleAll();
      } else scheduleAll();
    },
    stop() { clearTimers(); slots.clear(); if (watchdog) clearIntervalFn(watchdog); watchdog = null; },
    getStatus() { return { message: statusMessage, scheduledSlots: slots.size }; },
    destroy() { destroyed = true; this.stop(); unsubscribe(); }
  };
}
