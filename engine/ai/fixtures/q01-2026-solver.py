# Reference solver output for KIM101E 2026 Q1 (bomb calorimeter vs piston): what the solver step should produce.
import json
facts = {}
def fact(name, value, unit="", means=""):
    facts[name] = {"value": value, "unit": unit, "means": means}
    return value

C = fact("C", 4.12, "kJ/K", "heat capacity of the bomb calorimeter")
dT = fact("dT", 18, "K", "temperature rise (18 °C = 18 K)")
q_bomb = fact("q_bomb", C * dT, "kJ", "heat released in the bomb")
dU = fact("dU", -q_bomb, "kJ", "internal energy change of the reaction")
dH = fact("dH", -72.16, "kJ", "heat at constant pressure (given)")
w = fact("work", dH - dU, "kJ", "P delta V, work of pushing back the air")
w_J = fact("work_J", w * 1000, "J", "work in joules")
P = fact("P", 101325, "Pa", "1 atm in pascals")
dV_m3 = fact("dV_m3", w_J / P, "m^3", "volume change")
dV_L = fact("dV_L", dV_m3 * 1000, "L", "volume change in litres")
fact("kelvin_offset", 273.15, "K", "0 °C in kelvin")
fact("J_per_L_atm", 101325 / 1000, "J", "work to push back 1 L of air at 1 atm")
# Twin problem ("your turn"), solved independently.
tC = fact("twin_C", 3.00, "kJ/K"); tdT = fact("twin_dT", 15, "K")
tdU = fact("twin_dU", -tC * tdT, "kJ"); tdH = fact("twin_dH", -44.00, "kJ")
tw = fact("twin_work", tdH - tdU, "kJ"); tdV = fact("twin_dV_m3", tw * 1000 / P, "m^3")
fact("twin_dV_L", tdV * 1000, "L")
print(json.dumps({"facts": facts, "answer_value": dV_L}))
