# Meshes

A mesh is an image with vertices. Meshes bend: bind one to several bones and each vertex follows them
by its weights, so a sleeve bends at the elbow, a torso twists and a tail curls. In Animate mode, you
can also move vertices directly and key the shape (deform keys).

![NILA's torso mesh in Setup mode: the outline and inner vertices over the image](images/mesh-vertices.jpg "Editing the vertices of the torso mesh")

## Turning an image into a mesh

1. In Setup mode, select the image's slot.
2. Press **Convert to mesh** in the inspector. The image is replaced by a mesh with four vertices
   at its corners, and mesh editing starts.
3. Click to add vertices: around the visible shape of the image to outline it, and inside where it
   should bend. **Edit mesh** edits it again later.

AutoRig makes meshes for bending parts by itself.

## Generating a mesh from the image

Instead of clicking every vertex, let Rigby2D trace the image. While editing a mesh in Setup mode,
set the options under **Generate from image** in the mesh panel and press **✦ Generate mesh**:

| Option | What it does |
| --- | --- |
| Outline points | Exactly how many vertices the outline gets (holes and other shapes share them, by length). Fewer for props, more where the art bends. |
| Alpha threshold | How opaque a pixel must be (1 to 254) to count as part of the shape. |
| Expand | Grows (or, negative, shrinks) the shape by whole pixels before tracing, to leave a margin. |
| Smoothing | Rounds off pixel steps in the outline before it is simplified. |
| Interior | Adds evenly spaced inner vertices (None, Low, Medium, High) so the mesh bends smoothly. |
| Min. angle | 0 is off. Above it, inner vertices are added until no triangle has a smaller angle, so weights are easier to tune around bends. The outline keeps its exact points. |
| Shapes | When the image has separate shapes: **Largest only**, **All, one mesh** (every shape in this mesh) or **All, one mesh each** (every other shape becomes a mesh of its own, in a new slot just above this one). |
| Detect holes | Traces inner contours too, so transparent holes (a ring, a handle) are left out of the mesh. |

The outline always contains every pixel above the threshold: when it uses few points, its edges are
pushed out so they never cut into the art. After the first generate, changing an option regenerates
the mesh right away, so you can watch the vertex count change. The status bar shows the vertex and
triangle counts. A weighted mesh keeps its bones: the new vertices take the weights of the old mesh
where they are. The settings are remembered, so the next part can use the same ones, and **Reset**
returns to the defaults. Tiny specks of stray pixels are ignored.

![A ring and a disc traced into one mesh: the ring's hole is left out, two locked vertices are squares, and the panel shows Min. angle, Shapes and Detect holes](images/mesh-generate-shapes.png "Two shapes in one mesh, with the hole detected and two locked vertices")

With **All, one mesh each**, generating again replaces the meshes it made before instead of adding
more. A mesh with holes or several shapes keeps every outline as an edge (Spine's mesh edges), so
adding, moving or deleting vertices later never fills the holes in.

A single closed, solid SVG fill can supply the outline directly, preserving fractional
coordinates. Set **Smoothing** and **Expand** to zero to keep sharp corners. Strokes,
clipping, multiple shapes and negative expansion use the image alpha instead.

### Keeping vertices you placed

Vertices you **lock** stay exactly where they are when the mesh is generated again (position,
texture and weights); only the rest is recomputed, and **Outline points** counts the rest. Select
vertices and press **Lock selected** (again to unlock), or **Unlock all**. Moving a vertex by hand
locks it too, so tweaking first and changing an option afterwards is safe. Locked vertices are drawn
as squares; a locked outline vertex joins the nearest outline. Locks are saved in the `.rigby` file
and never exported.

## Editing vertices

With **Vertices** selected in the mesh panel:

| To | Do |
| --- | --- |
| Add a vertex inside | Click inside the mesh. |
| Extend the outline | Click near or outside the outline. |
| Move vertices | Drag them over the image. |
| Select several | <kbd>Ctrl</kbd>+click, or <kbd>Ctrl</kbd>+drag a box. |
| Delete | Select and press <kbd>Delete</kbd>. |

The mesh panel shows the vertex count (outline and inner) and whether it is weighted. Rigby2D
triangulates the mesh for you. Put vertices where the image should bend: rows across a joint bend
smoothly, and few vertices elsewhere keep the mesh light.

**Finish editing** finishes editing.

## Weights

A weighted mesh follows several bones. Each vertex has a weight per bone, and the weights of a vertex
add up to 1.

1. Select the bones the mesh should follow: <kbd>Ctrl</kbd>+click them in the tree or the viewport.
2. Press **Bind to N selected bones**. Each vertex is weighted to the nearest of those bones. Bind
   at least two bones: with one, every vertex has all its weight on it and there is nothing to paint.
3. Switch to **Weights** to refine them by painting. With a mesh selected in Setup mode, the
   **Weights** button on the viewport toolbar does this in one click, without opening the mesh first;
   click it again to stop painting.

![Painting weights on NILA's torso: red where the paint bone has full weight, blue where it has none](images/mesh-weights.jpg "Weights mode: red is full weight for the paint bone, blue is none")

| Setting | Meaning |
| --- | --- |
| **Paint bone** | The bone you are painting weight for. ● marks bones the mesh uses. Starts with the last bone you selected, if the mesh uses it. |
| **Brush** | Brush radius in pixels. |
| **Strength** | The most one stroke changes the weight. Going over the same spot again in one stroke adds nothing; a new stroke does. |
| **Mode** | *Add* or *Subtract* (hold <kbd>Shift</kbd> to subtract while painting). |

Drag over the mesh to paint. Colors show the paint bone's weight: red is full weight, blue none.
Painting moves weight between bones: a stroke with the bone that already has all of a vertex's weight
changes nothing, and the status bar says so. Pick another paint bone, or <kbd>Ctrl</kbd>+click it.
Hover a vertex to see every bone that moves it, with its share as a percentage, strongest first
(for example *shin 87% · thigh 13%*).
**Unbind** removes the weights; the mesh then follows its slot's bone only.

### Exact weights per vertex

Select a vertex in **Vertices** mode and **Vertex weights** lists every bone it follows with its exact
percentage. Select several to set them all at once: `~` marks an average where they differ.

![Vertex weights in the inspector: UpperArm_R 35% and Forearm_R 12.5%, both locked, and Piega_R 52.5%](images/mesh-vertex-weights.jpg "Two typed values are locked, and the third bone has the rest.")

*Art: Alistair from Sin Destiny, by Cristian*

1. Pick bones in **Add a bone…** until every bone you need has a row.
2. Click a value, type the percentage and press <kbd>Tab</kbd> to go to the next one.
3. The last bone gets what is left, so you never have to work it out.


- **Type or drag a value** and the bones you have not typed yet share the rest, so the total stays at
  100%. A typed value is locked (the closed lock) and holds while you type the next ones. If the locked
  values leave no room, they give way to the newest one.
- **Add a bone…** adds a row at 0%, ready for a value. **✕** removes a bone and gives its weight to the
  others.
- **Normalize** scales weights that do not add up to 100%, as in some imported meshes.
- **Click a bone's name** to make it the paint bone.
- The table is also in **Weights** mode, above the weight tools, for the same selected vertices.

For a seam between two meshes, [weld the vertices](#welding-two-meshes) instead of typing the same
numbers twice: whatever you set on one side is set on the other.

### Weight tools

Below the brush, **Weight tools** change many vertices at once. They work on the vertices selected in
Vertices mode, or on the whole mesh when none are selected, and every vertex still adds up to 100%.

- **Smooth** blends each vertex with its neighbours, softening hard edges between bones.
- **Normalize** makes every vertex add up to 100%.
- **Prune** removes weights below the value next to it, so vertices follow fewer bones.
- **Limit** keeps only the heaviest bones of each vertex (4 by default), for engines with a limit.
- **Exact weight ▸ Set** gives the paint bone exactly that weight; the other bones share the rest.
- **Mirror right to left** / **left to right** copies one half of the mesh onto the other, swapping
  left and right bones by name (`arm_l` and `arm_r`, `L_hand` and `R_hand`, `leftLeg` and `rightLeg`).

> [!NOTE]
> Deform keys survive weight edits: when a vertex gains or loses a bone, or you bind or unbind the
> mesh, its keys are rewritten for the new bones. Only adding or removing vertices drops them, and the
> status bar says how many.

### Testing weights while you paint

You don't need a test animation to see what the weights do. While painting:

- **Alt+drag a bone** to try a pose: near the bone's start it moves the bone, elsewhere on it the bone
  turns toward the cursor. The mesh bends exactly as it will in animation, and the brush and colors
  follow the posed mesh, so you can keep painting on it. Bones moved by IK follow their target:
  Alt+drag the target.
- **Wiggle** swings the paint bone back and forth (by the angle next to it) while you paint, so every
  stroke shows its effect at once. For a bone in an IK chain it swings the chain's target.
- **Reset** puts every bone back. The setup pose never changes: the test pose is for looking only, is
  not saved, and ends when you leave weight painting. While it is on, the orange **Test pose · Reset**
  notice in the menu bar does the same in one click. Undo doesn't reset the test pose.

> [!TIP]
> A crease at a joint means the weights change too suddenly across it: wiggle the bone and paint a
> softer blend over two or three rows of vertices.

## Deforming in Animate mode

In Animate mode, **Deform mesh** lets you move vertices over time:

- Drag vertices to key their positions at the current frame; drag a box (or <kbd>Ctrl</kbd>+click)
  to select several and move them together.
- Keys appear in the dopesheet as the slot's **deform** row.

Deform keys add to what the bones do, so you can squash a face for a blink, bulge a cheek or wobble a
belly on top of the skeletal animation.

## Welding two meshes

A sleeve in two images, an upper arm and a forearm, opens at the elbow unless both meshes move alike
there. **Weld** ties chosen vertices of one mesh to vertices of another, so you shape the seam once.

![The same elbow bent twice: without welding the seam is open, welded it is closed](images/mesh-weld-compare.jpg "The same edit on the upper arm, without and with welding.")

*Art: Alistair from Sin Destiny, by Cristian*


1. Edit one of the meshes in Setup mode, in **Vertices**, and select the vertices of the seam.
2. In the **Weld** section, press **Weld selected…**. The nearest mesh is chosen and each vertex is
   paired with the nearest one there; dashed lines in the viewport show the pairs. Choose another mesh in
   **Weld to**, or, with a single vertex selected, **Pick the other vertex** and click it.
3. **Keep** is the side that stays as it is. The panel says what changes on the other one.
4. Press **Weld**. Welded vertices have a green ring.

![The Weld section with three pairs found on the Forearm_R mesh](images/mesh-weld-pairs.jpg "Three seam vertices, each paired with the one on the forearm.")

*Art: Alistair from Sin Destiny, by Cristian*


From then on, whatever you do to one side also happens to the other, in one undo step: moving the vertex,
painting or smoothing its weights, and keying corrective shapes in Animate mode. All other vertices of
both meshes stay independent, so the inside of an elbow can still fold.

> [!NOTE]
> A deform key eases every vertex of its mesh at once. Where a welded vertex has corrective shapes, both
> meshes therefore share key times and easing: retiming, easing or deleting a key on one does the same on
> the other. In animations where no welded vertex is shaped, each mesh keeps its own timing.

To check a seam, bend the joint in Animate mode, or paint in **Weights** mode with
[**Wiggle**](#testing-weights-while-you-paint) on.

**Unweld** ends it and leaves both meshes as they are. Removing a welded vertex or unbinding its mesh
unwelds it too. Generating a mesh again keeps its welded vertices. Welds are saved in the `.rigby` file
only: exports have ordinary weights and deform keys, and need nothing from the runtime.

## Warp deformers

A warp deformer is a lattice, a grid of points over one or more meshes: drag its points and the
meshes bend smoothly with them, without moving vertices one by one. Lattices can sit inside
lattices: a parent reshapes a whole part (a head), children make local changes (an eye, a cheek),
and they add up.

- **Add one:** select a bone and, in the inspector's **Warp deformers** section, press **Add warp**.
  It covers the pictures on that bone that no warp moves yet; image parts become grid meshes so
  they can bend. The lattice shows in the viewport while you edit it (**Edit**, **Done** or Esc).
- **In Setup mode** dragging a point reshapes the meshes for good, like a paint program's warp: the
  lattice then rests again.
- **In Animate mode** dragging a point keys the whole lattice at the current frame. Between keys the
  lattice moves along the key's curve.
- **Grid** sets the number of cells across and up. Changing it keeps the deformation of every key
  (the new points take the old lattice's shape where they sit), so you can start coarse and add
  detail where you need it.
- **Inside** puts the lattice inside another one, and **Child warp** adds a lattice over one of a
  warp's meshes, inside it.
- **Moving points:** drag a point to move it; Shift-click picks several points, then drag any of
  them to move them together; drag inside the lattice (not on a point) to move the whole shape.
  Click outside to clear the picks.

Warps are editing tools: they are baked into ordinary mesh deform keys, added to any keys the mesh
has of its own (a [2.5D turn](poses-and-faces.md#25d-turn) included), so exports and every runtime
play them with nothing extra. Edit the lattice again and the keys are baked again; delete a warp and
the meshes get their own keys back.

## Linked meshes

A linked mesh shows another image with the same vertices, triangles and weights as a mesh. Use it for
alternate drawings of a bending part, such as a sleeve in another color for a different outfit.

On a mesh, choose an image in **Linked mesh with image…**. *Use the deform keys of the parent mesh*
decides whether it also follows the mesh's deform keys. Edit the parent mesh; the linked ones follow.

## Image sequences on meshes

Meshes can play numbered image sequences. See [Image sequences](bones-and-slots.md#image-sequences).
