import { NativeTabs } from 'expo-router/unstable-native-tabs';
import { Build17Colors } from '../../constants/Build17';

// A real UITabBarController (react-native-screens' native tabs), replacing the
// JS tab bar build 10 drew by hand with 9pt uppercase Saira labels. What that
// buys, all from the system rather than imitated:
//   * SF Symbols that switch to their filled variant when selected;
//   * the translucent bar — Liquid Glass on iOS 26, which also minimises the bar
//     while scrolling down, the way Music and News behave;
//   * tap-the-active-tab to scroll to top / pop to root;
//   * screens stay mounted between switches, so returning to a tab is instant.
//
// Order is by how often each is used for a decision: Home, then where to hunt,
// then the map of it, photos, and property-grounded AI.

export default function TabsLayout() {
  return (
    <NativeTabs
      tintColor={Build17Colors.action}
      minimizeBehavior="onScrollDown"
      blurEffect="systemChromeMaterialDark"
      labelStyle={{ default: { color: Build17Colors.muted }, selected: { color: Build17Colors.action } }}
      iconColor={{ default: Build17Colors.muted, selected: Build17Colors.action }}
    >
      {/* Home's hero art runs up under the status bar, so the automatic
          top inset the tab would otherwise force on its ScrollView is off;
          Home pads for the tab bar itself. */}
      <NativeTabs.Trigger name="(home)" disableAutomaticContentInsets>
        <NativeTabs.Trigger.Icon sf={{ default: 'house', selected: 'house.fill' }} />
        <NativeTabs.Trigger.Label>Home</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="forecast">
        <NativeTabs.Trigger.Icon sf={{ default: 'binoculars', selected: 'binoculars.fill' }} />
        <NativeTabs.Trigger.Label>Movement</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="map">
        <NativeTabs.Trigger.Icon sf={{ default: 'map', selected: 'map.fill' }} />
        <NativeTabs.Trigger.Label>Map</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="photos">
        <NativeTabs.Trigger.Icon sf={{ default: 'photo.on.rectangle', selected: 'photo.fill.on.rectangle.fill' }} />
        <NativeTabs.Trigger.Label>Photos</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="ai" disableAutomaticContentInsets>
        <NativeTabs.Trigger.Icon sf="sparkles" />
        <NativeTabs.Trigger.Label>AI</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
