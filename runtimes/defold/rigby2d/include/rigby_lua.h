// SPDX-License-Identifier: MIT OR Apache-2.0
// Lua helpers shared by the `rigby` module (extension.cpp) and the rigbymodel component
// (comp_rigby_model.cpp): state machine input values and the event tables scripts receive.

#ifndef RIGBY_LUA_H
#define RIGBY_LUA_H

#include <dmsdk/sdk.h>

#include <rigby.h>

namespace rigby_lua {

/// Reads a state machine input value at `index`: a boolean, a number, a string (an enum value),
/// a vector3 / vector4 or a table { x, y } (a 2D vector). False for anything else.
inline bool machine_value(lua_State* L, int index, rigby::MachineValue& out) {
    switch (lua_type(L, index)) {
    case LUA_TBOOLEAN: out = rigby::MachineValue::boolean(lua_toboolean(L, index) != 0); return true;
    case LUA_TNUMBER: out = rigby::MachineValue::number(lua_tonumber(L, index)); return true;
    case LUA_TSTRING: out = rigby::MachineValue::enumeration(lua_tostring(L, index)); return true;
    case LUA_TTABLE: {
        lua_getfield(L, index, "x");
        lua_getfield(L, index, "y");
        bool ok = lua_isnumber(L, -2) && lua_isnumber(L, -1);
        if (ok) out = rigby::MachineValue::vector(lua_tonumber(L, -2), lua_tonumber(L, -1));
        lua_pop(L, 2);
        return ok;
    }
    default: break;
    }
    if (dmVMath::Vector3* v = dmScript::ToVector3(L, index)) {
        out = rigby::MachineValue::vector(v->getX(), v->getY());
        return true;
    }
    if (dmVMath::Vector4* v = dmScript::ToVector4(L, index)) {
        out = rigby::MachineValue::vector(v->getX(), v->getY());
        return true;
    }
    return false;
}

/// Pushes a state machine input's value (a 2D vector as a vector3 with z = 0).
inline void push_machine_value(lua_State* L, const rigby::MachineValue& v) {
    switch (v.kind) {
    case rigby::MachineValue::Bool: lua_pushboolean(L, v.b); break;
    case rigby::MachineValue::Number: lua_pushnumber(L, v.n); break;
    case rigby::MachineValue::Enum: lua_pushstring(L, v.s.c_str()); break;
    case rigby::MachineValue::Vector: dmScript::PushVector3(L, dmVMath::Vector3((float)v.v[0], (float)v.v[1], 0.0f)); break;
    }
}

/// Sets an event key's fields on the table on top of the stack: name, time, int, float, string,
/// audio, volume, balance.
inline void set_event_fields(lua_State* L, const rigby::Event& ev) {
    lua_pushstring(L, ev.name.c_str());
    lua_setfield(L, -2, "name");
    lua_pushnumber(L, ev.time);
    lua_setfield(L, -2, "time");
    lua_pushnumber(L, (lua_Number)ev.int_value);
    lua_setfield(L, -2, "int");
    lua_pushnumber(L, ev.float_value);
    lua_setfield(L, -2, "float");
    if (ev.string.has) {
        lua_pushstring(L, ev.string.value.c_str());
        lua_setfield(L, -2, "string");
    }
    if (ev.audio.has) {
        lua_pushstring(L, ev.audio.value.c_str());
        lua_setfield(L, -2, "audio");
    }
    lua_pushnumber(L, ev.volume);
    lua_setfield(L, -2, "volume");
    lua_pushnumber(L, ev.balance);
    lua_setfield(L, -2, "balance");
}

/// Pushes a state machine event as a table: kind ("state_enter", "state_exit",
/// "transition_start", "transition_end" or "event") and layer (its name), with state (enter, exit,
/// event), from and to (transitions), and for "event" the event key's fields.
inline void push_machine_event(lua_State* L, const rigby::MachineData& data, const rigby::MachineEvent& e) {
    static const char* kinds[] = {"state_enter", "state_exit", "transition_start", "transition_end", "event"};
    const rigby::LayerData& layer = data.layers[e.layer];
    lua_createtable(L, 0, 12);
    lua_pushstring(L, kinds[e.kind]);
    lua_setfield(L, -2, "kind");
    lua_pushstring(L, layer.name.c_str());
    lua_setfield(L, -2, "layer");
    if (e.kind == rigby::MachineEvent::TransitionStart || e.kind == rigby::MachineEvent::TransitionEnd) {
        lua_pushstring(L, layer.states[e.from].name.c_str());
        lua_setfield(L, -2, "from");
        lua_pushstring(L, layer.states[e.to].name.c_str());
        lua_setfield(L, -2, "to");
    } else {
        lua_pushstring(L, layer.states[e.state].name.c_str());
        lua_setfield(L, -2, "state");
    }
    if (e.kind == rigby::MachineEvent::Keyed) set_event_fields(L, e.event);
}

/// The layer argument at `index`: a layer name, or nil for the first layer.
inline std::string layer_arg(lua_State* L, int index, const rigby::MachineData& data) {
    if (lua_isnoneornil(L, index)) return data.layers.empty() ? std::string() : data.layers[0].name;
    return luaL_checkstring(L, index);
}

/// Pushes a layer's current state, and while a transition blends its source, target and
/// progress (0 to 1): state[, from, to, progress]. Nothing for an unknown layer.
inline int push_current_state(lua_State* L, const rigby::StateMachine& m, const std::string& layer) {
    int l = m.layer_index(layer);
    const std::string* state = l >= 0 ? m.current_state((size_t)l) : 0;
    if (!state) return 0;
    lua_pushstring(L, state->c_str());
    std::string from, to;
    double progress = 0;
    if (!m.transition_of((size_t)l, from, to, progress)) return 1;
    lua_pushstring(L, from.c_str());
    lua_pushstring(L, to.c_str());
    lua_pushnumber(L, progress);
    return 4;
}

}  // namespace rigby_lua

#endif
