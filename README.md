# Meow City

A New York City simulation built with [three.js](https://threejs.org/), WebGPURenderer, and TSL. Explore Manhattan on foot, by car, by bicycle, or by helicopter — with GTA-style missions, weapons and a wanted system.

[Try it live](https://meow-city.onrender.com/)

## Playing

- Switch between **Person**, **Car**, **Moto**, and **Helicopter** with the mode buttons or keys `1`–`4`. Open the vehicle picker to choose a car body or one of six motorbikes: City, Courier, NRG-500 Racing, Sanchez Dirt Bike, Freeway Cruiser, and Faggio Scooter. Your selection is saved and keeps working after a reload.
- Press **E** or the **Steal vehicle / Get out** button to exit the current ride or steal the nearest street car or parked motorbike. Parked bikes are marked with blue rings at Times Square, Bryant Park, the Flatiron, One World Trade Center, and the Chrysler Building. The stolen vehicle's body type and paint carry over into your ride.
- Use the **Pizza**, **Taxi**, or **Ammu** shortcut buttons or the **All missions** board to start a job directly. Press **Stop** or `X` to cancel an active mission and return to free roam; the mission route and progress bar clear immediately.
- **Taxi Driver** is a five-fare GTA-style run: collect a passenger at the yellow pickup beacon, drive them to the green drop-off beacon, and repeat. The fare is visible waiting on the sidewalk, sits in the cab while riding, and leaves at each drop-off. The GPS and radar follow the current leg, so they reroute as soon as a fare ends.
- **Pizza Delivery** starts at a rotating Pizza Corner, collects the order, then follows five drop-off clients one at a time. The delivery route uses the same current-leg guidance.
- **GTA-style side jobs** include **Ammu-Nation Run** (ammo crates), **Pizza Corner Rush** (pizza boxes), **Depot Supply Run** (supply crates), **Vigilante Patrol**, and **Paramedic Rescue**. Each has its own pickup/drop-off chain, reward, and route guidance.
- The campaign runs through pizza delivery, taxi fares, package delivery, street racing, sightseeing, bike courier, survival, and a helicopter sky tour. Finish the whole campaign to advance a level: rewards rise and the route changes.
- Missions must be completed in order and in the required mode. Check the mission card for the current leg. Pickups have amber markers, drop-offs green markers, and the finish orange-red. A live progress bar tracks each leg.
- Teleports now include Ammu-Nation, Pizza Corner, the 24/7 Depot, Midtown Hospital, and Midtown Police Precinct.
- Open the full map with `M`. It draws the active mission guide route to the current leg target; a manual waypoint is used when no mission is active. On touch screens a compact live minimap now stays above the movement controls.

## Make it your own

Fork it, remix it, improve it, break it. Make games, animations, films, experiments, or something completely different. Use it as a starting point and take it wherever you want. Have fun!

Bringing it to your own city? [PORTING.md](PORTING.md) maps out what's reusable, what reads replaceable data, and what's New York through and through.

Explore other cities and community remixes in [Slop Cities](https://github.com/zz85/slop-cities).

## License and data

The project code is available under the [MIT License](LICENSE).

Geographic data: NYC Open Data (including [building footprints and heights](https://data.cityofnewyork.us/City-Government/BUILDING/5zhs-2jue) and [tree locations](https://data.cityofnewyork.us/Environment/Forestry-Tree-Points/hn5i-inap)), [MTA subway entrances](https://data.ny.gov/Transportation/MTA-Subway-Entrances-and-Exits-2024/i9wp-a4ja), and © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL). Third-party data and dependencies retain their respective licenses.
