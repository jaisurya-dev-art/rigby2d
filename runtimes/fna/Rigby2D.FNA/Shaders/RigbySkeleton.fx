// SPDX-License-Identifier: MIT OR Apache-2.0
// Rigby2D skeleton effect for FNA: a D3D9 effect compiled with fxc /T fx_2_0 (FNA translates it for
// Direct3D 11, Vulkan, Metal and OpenGL). Rebuild RigbySkeleton.fxb with build.ps1 after a change.
//
// Two-color tint, as in the Rigby2D editor: a texel's color c (straight) maps white to the light
// color and black to the dark color, c * light + (1 - c) * dark. The output is premultiplied, so one
// set of blend states serves pages with premultiplied and straight alpha. Worked in premultiplied
// space, with p = c * texel alpha, the tint needs no division:
//   rgb = light.a * (p * light.rgb + (texel.a - p) * dark.rgb * dark.a),   alpha = texel.a * light.a

// Keep the FNA fx_2_0 path unchanged unless compiling a MonoGame effect.
#if defined(RIGBY_MGFX)
    #if defined(OPENGL)
        #define RIGBY_POSITION POSITION0
        #define RIGBY_TARGET COLOR0
        #define RIGBY_VS vs_3_0
        #define RIGBY_PS ps_3_0
    #else
        #define RIGBY_POSITION SV_POSITION
        #define RIGBY_TARGET SV_Target0
        #define RIGBY_VS vs_4_0_level_9_1
        #define RIGBY_PS ps_4_0_level_9_1
    #endif
#else
    #define RIGBY_POSITION POSITION0
    #define RIGBY_TARGET COLOR0
    #define RIGBY_VS vs_2_0
    #define RIGBY_PS ps_2_0
#endif

float4x4 WorldViewProjection;
float Pma; // 1 when the atlas page stores premultiplied color, 0 for straight alpha

texture Texture;
sampler TextureSampler = sampler_state
{
    Texture = <Texture>;
};

struct VertexInput
{
    float4 Position : POSITION0;
    float4 Light    : COLOR0;    // straight alpha
    float2 Uv       : TEXCOORD0;
    float4 Dark     : COLOR1;    // rgb = dark color, a = 1 when the slot has one
};

struct VertexOutput
{
    float4 Position : RIGBY_POSITION;
    float4 Light    : COLOR0;
    float4 Dark     : COLOR1;
    float2 Uv       : TEXCOORD0;
    float Pma      : TEXCOORD1;
};

VertexOutput VertexMain(VertexInput input)
{
    VertexOutput output;
    output.Position = mul(input.Position, WorldViewProjection);
    output.Light = input.Light;
    // The dark color's presence flag folded in once per vertex instead of once per pixel.
    output.Dark = float4(input.Dark.rgb * input.Dark.a, 1.0);
    output.Uv = input.Uv;
    // Share the alpha-mode constant with the transform in the vertex shader.
    output.Pma = Pma;
    return output;
}

float4 PixelMain(VertexOutput input) : RIGBY_TARGET
{
    float4 t = tex2D(TextureSampler, input.Uv);
    float3 p = lerp(t.rgb * t.a, t.rgb, input.Pma);
    float3 rgb = p * input.Light.rgb + (t.a - p) * input.Dark.rgb;
    return float4(rgb, t.a) * input.Light.a;
}

technique RigbySkeleton
{
    pass Main
    {
        VertexShader = compile RIGBY_VS VertexMain();
        PixelShader = compile RIGBY_PS PixelMain();
    }
}
