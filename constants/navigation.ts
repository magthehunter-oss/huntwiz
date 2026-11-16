import { Platform } from 'react-native';
import type { NativeStackNavigationOptions } from '@react-navigation/native-stack';
import { Colors } from './Colors';

// Native UINavigationBar settings shared by every tab's stack: the collapsing
// large title, a translucent bar the content scrolls under, and the minimal
// back chevron. Build 10 drew its own headers inside each ScrollView, which is
// why nothing collapsed, blurred, or swiped back the way iOS does.
//
// On iOS 26 the system draws its Liquid Glass scroll-edge effect for a
// transparent bar on its own, and adding a blur on top of it doubles the
// effect — so the blur is only requested on earlier versions.

const IOS_26 = Platform.OS === 'ios' && parseInt(String(Platform.Version), 10) >= 26;

export const largeTitleHeader: NativeStackNavigationOptions = {
  headerLargeTitle: true,
  headerTransparent: Platform.OS === 'ios',
  headerBlurEffect: IOS_26 ? undefined : 'systemChromeMaterialDark',
  headerShadowVisible: false,
  headerLargeTitleShadowVisible: false,
  headerLargeStyle: { backgroundColor: 'transparent' },
  headerStyle: Platform.OS === 'ios' ? undefined : { backgroundColor: Colors.background },
  headerTitleStyle: { color: Colors.label },
  headerLargeTitleStyle: { color: Colors.label },
  headerTintColor: Colors.tint,
  headerBackButtonDisplayMode: 'minimal',
  contentStyle: { backgroundColor: Colors.background },
};

/** Same bar, standard (small) title — for detail pages pushed onto a stack. */
export const inlineTitleHeader: NativeStackNavigationOptions = {
  ...largeTitleHeader,
  headerLargeTitle: false,
};
