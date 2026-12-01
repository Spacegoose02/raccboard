// Android push notifications (Firebase Cloud Messaging), only inside the app and only when the
// server has FCM_SERVICE_ACCOUNT set. Tapping a notification opens its card.
import { api } from './api.js';
import { IS_NATIVE } from './config.js';
import { navigate } from './router.js';
import { pushTarget } from './pushTarget.js';

let currentToken = '';
let started = false;

export async function startPush() {
  if (!IS_NATIVE || started) return;
  started = true;
  try {
    const { enabled } = await api.get('/push/status');
    if (!enabled) return;
    const { PushNotifications } = await import('@capacitor/push-notifications');
    let perm = await PushNotifications.checkPermissions();
    if (perm.receive === 'prompt' || perm.receive === 'prompt-with-rationale') perm = await PushNotifications.requestPermissions();
    if (perm.receive !== 'granted') return;
    await PushNotifications.createChannel?.({ id: 'inbox', name: 'Notifications', description: 'Mentions, cards you were added to and due dates', importance: 4 }).catch(() => {});
    await PushNotifications.addListener('registration', ({ value }) => {
      currentToken = value;
      api.post('/push/devices', { token: value, platform: 'android' }).catch(() => {});
    });
    await PushNotifications.addListener('registrationError', (e) => console.warn('Push registration failed', e));
    await PushNotifications.addListener('pushNotificationActionPerformed', ({ notification }) => navigate(pushTarget(notification.data)));
    // In the foreground, refresh the bell instead of showing a system notification.
    await PushNotifications.addListener('pushNotificationReceived', () => window.dispatchEvent(new Event('rb:notifications')));
    await PushNotifications.register();
  } catch (e) {
    started = false;
    console.warn('Push setup failed', e);
  }
}

// On sign-out, stop this phone getting the previous account's notifications.
export async function stopPush() {
  if (!currentToken) return;
  await api.post('/push/devices/remove', { token: currentToken }).catch(() => {});
  currentToken = '';
  started = false;
}
