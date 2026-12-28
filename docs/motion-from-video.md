# Motion from video

Film someone moving and turn it into an animation on your character. Rigby2D tracks the person's
body in the video, pins their feet to the ground and writes clean keys you can edit like any
others. It runs on your computer: nothing is uploaded, and it works offline.

![The Motion from video dialog: a split-screen clip with a box drawn around the side-view actor, the tracked points over his crouch, and the options beside it](images/motion-from-video-dialog.jpg "A jump filmed from the side, boxed and tracked. Video: Forward Jump Animation Reference by Endless Reference, CC BY 3.0")

## Making an animation from a video

1. Open the character that should get the animation.
2. Choose *Tools ▸ Motion from video…* and pick a video (`.mp4`, `.webm`, `.mov`, `.m4v`, `.mkv` or
   `.ogv`).
3. If more than one person is in the picture, drag on the video to draw a box around the actor.
   Only the inside of the box is tracked. **Track the whole picture** removes the box.
4. Set the part of the video to use and the options (see below), then press **Track**. The tracked
   points are drawn over the video as it goes: pink for the actor's left side, blue for the right.
5. Scrub the video to check the points, then press **Make animation**. It is one undo step.

The new animation opens in Animate mode. If the character already has an animation of that name,
tick **Replace** to overwrite it.

![NILA in the air with her knees tucked, mid-jump, in the editor with the new jump animation's keys in the dopesheet](images/motion-from-video-result.jpg "The same jump on NILA: planted feet, the take-off and the tucked knees come from the video")

> [!TIP]
> Film the whole body, head to feet, with a still camera. Side views and front views both work.
> Plain clothes against a plain background track best; loose clothes and dark rooms make the
> points wander.

## Options

| Option | |
| --- | --- |
| **Animation** | The new animation's name. It starts as the video's file name. |
| **Part of the video** | Start and end, in seconds. **From here** and **To here** set them from the scrubber. |
| **Frames per second** | How often the video is sampled. It starts at the project's frame rate. |
| **Key detail** | **Light** keeps the fewest keys, **Close** follows the video most closely, **Balanced** is between. |
| **Pin resting feet to the ground** | Feet that rest on the ground stay planted instead of sliding with tracking noise. |
| **Move the hips (root motion)** | The hips travel as the actor does. Off, the character moves on the spot. |
| **Key draw order when arms pass in front** | Arms are drawn in front of the body while they really are in front. |
| **Mirror** | The actor's left becomes the character's right, so the motion goes the other way. |

Changing the part of the video, the frame rate or the box needs **Track again**. The other options
apply when you press **Make animation**.

## Body parts and bones

The character's bones are matched to body parts by name, the same way as in
[Retargeting](retargeting.md#how-bones-are-matched): `upperarm_l`, `L_UpperArm` and `arm.L` are all
the left upper arm. Control bones such as `ik_foot_l` are skipped. Open **Body parts and bones** to
check the matches or pick a bone yourself, or choose *(none)* to leave a part unkeyed.

The parts are the hips, torso, neck, head, and on each side the upper arm, forearm, hand, thigh,
shin and foot. Left and right are the actor's own. In a side view, the side nearer the camera is
matched to bones named `front` or `near`, and the other side to `back`, `rear` or `far`.

## How it works

- **Your character keeps its proportions.** Bones are turned to point the way the actor's limbs
  point; they are not stretched to the actor's lengths. Movement is scaled by the ratio of the
  character's legs to the actor's.
- **Feet stay planted.** Frames where a foot rests on the ground are found from its height and
  speed. While it rests, the leg is solved with two-bone IK so the foot holds still, the knee bends
  the way the actor's does, and the hips drop a little if the leg could not otherwise reach.
- **Camera pans are cancelled.** The hips move relative to the planted feet, so a camera that
  follows the actor does not slide the character.
- **The tracking is cleaned.** Lost frames are filled in, jitter is smoothed without lag, and
  frames where left and right were swapped are corrected.
- **Keys are reduced.** The motion is kept as a few curved keys instead of one key per frame, and
  extra keys are added wherever a planted foot would otherwise drift.
- **IK is muted.** IK constraints that would fight the captured angles get a mix of 0 in the new
  animation. Your other animations keep their IK.

## Limits

- The video is flat, so depth is a guess: a forearm pointing at the camera can read as a short arm.
- A character drawn facing the front shows a side-view performance folded, and the other way
  round. Film from the side your character is drawn from.
- Very different proportions show: a short-armed character reaching overhead may touch its face.
- One person is tracked at a time. Hands, fingers and faces are not tracked.
- Tracking plays the video through once, on the graphics card when it can and on the processor
  otherwise. An eight-second clip takes about half a minute on a laptop's built-in graphics.

The jump in the pictures on this page is from
[Forward Jump Animation Reference](https://www.youtube.com/watch?v=BGdWwOacUrs) by
[Endless Reference](https://www.youtube.com/channel/UCRvspTjApofA2Yg3i10gTdQ), shared under
[CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). The pictures show frames of it with
the tracked points drawn on top.
