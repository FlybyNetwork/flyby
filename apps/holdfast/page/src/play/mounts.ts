// How the pistol sits on the right hand bone, and how the first-person view is drawn: shared by the game and the rig its
// tests build in Node, which cannot load the browser modules that use them.
export const GUN_IN_HAND = {
  position: [-3.2697, 0.4755, 7.3359],
  quaternion: [-0.31959, -0.4832, -0.61769, -0.53182],
  scale: 100,
};
// The first-person view is drawn shrunk toward the eye. From the eye that looks exactly the same, and it keeps the gun
// inside the player's own space, so it cannot poke into a wall the player stands against.
export const SHRINK = 0.3;

export const INDEX_ROTATION = [0.03245, -0.2611, -0.0635, 0.96267] as const;
