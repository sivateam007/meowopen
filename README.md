# Meow City

A New York City simulation built with [three.js](https://threejs.org/), WebGPURenderer, and TSL. Explore Manhattan on foot, by car, by bicycle, or by helicopter — with GTA-style missions, weapons and a wanted system.

[Try it live](https://meow-city.onrender.com/)

## Playing

- Switch between **Person**, **Car**, **Moto**, and **Helicopter** with the mode buttons or keys `1`–`4`. Open the vehicle picker to choose one of 13 car bodies or 10 motorbikes. The bikes are NYC Motorbike, Courier Motorbike, NRG-500 Racing Bike, Sanchez Dirt Bike, Freeway Cruiser, Faggio Scooter, Bati 801RR Superbike, Akuma Streetfighter, PCJ-600 Street Bike, and Hexer Chopper. The cars include the traffic staples plus the Banshee Sports Coupe, Sabre Muscle Car, Stretch Limousine, NYPD Patrol Car, MTA City Bus, FDNY Ambulance, and FDNY Fire Engine. Each bike has its own frame, tank, fork, and silhouette. Your selection is saved and keeps working after a reload.
- Press **E** or the **Steal vehicle / Get out** button to exit the current ride, get into your own car while on foot, or steal the nearest traffic car, city bus, or parked motorbike. Buses sit a little further from their pivot than cars, so their theft radius is extended for the longer body. Parked bikes are marked with blue rings at Times Square, Bryant Park, the Flatiron, One World Trade Center, and the Chrysler Building. The stolen vehicle's body type and paint carry over into your ride.
- Use the **Pizza**, **Taxi**, **Ammu**, **Ambulance**, **Fire**, or **Bus** shortcut buttons or the **All missions** board to start a job directly. Press **Stop** or `X` to cancel an active mission and return to free roam; the mission route and progress bar clear immediately.
- On touch screens the speed cluster stays pinned to the bottom right, so the live MPH readout remains readable alongside the joystick and compact minimap.
- **Taxi Driver** is a five-fare GTA-style run: collect a passenger at the yellow pickup beacon, drive them to the green drop-off beacon, and repeat. The fare is visible waiting on the sidewalk, sits in the cab while riding, and leaves at each drop-off. The GPS and radar follow the current leg, so they reroute as soon as a fare ends.
- **Pizza Delivery** starts at a rotating Pizza Corner, collects the order, then follows five drop-off clients one at a time. The delivery route uses the same current-leg guidance.
- **GTA-style side jobs** include **Ammu-Nation Run** and **Ammu-Nation Order** (gun-shop ammo crates; finishing the order arms you with a pistol), **Pizza Corner Rush** (pizza boxes), **Depot Supply Run** (supply crates), **Vigilante Patrol**, **Paramedic Rescue**, **Ambulance Service** (medical transport runs in an FDNY ambulance), **Firefighter Service** (emergency call-outs in a fire engine), **MTA Bus Driver** (city route stops in a bus), and **Limo Service** (executive pickups and drop-offs). Each has its own pickup/drop-off chain, reward, and route guidance.
- The campaign runs through pizza delivery, taxi fares, package delivery, street racing, sightseeing, bike courier, survival, and a helicopter sky tour. Finish the whole campaign to advance a level: rewards rise and the route changes.
- Missions must be completed in order and in the required mode. Check the mission card for the current leg. Pickups have amber markers, drop-offs green markers, and the finish orange-red. A live progress bar tracks each leg.
- Teleports now include Ammu-Nation, Pizza Corner, the 24/7 Depot, Midtown Hospital, and Midtown Precinct, alongside the landmark and district teleports.
- Open the full map with `M`. It draws the active mission guide route to the current leg target; a manual waypoint is used when no mission is active. On touch screens a compact live minimap now stays above the movement controls, and the mobile speed cluster remains visible.
- Gun-shop and street pickups restore a pistol; health pickups restore health and armor. The wanted system, NYPD response, and mission actors (waiting passengers, riders, and deliveries) all continue to update while a job is active.

## Make it your own

Fork it, remix it, improve it, break it. Make games, animations, films, experiments, or something completely different. Use it as a starting point and take it wherever you want. Have fun!

Bringing it to your own city? [PORTING.md](PORTING.md) maps out what's reusable, what reads replaceable data, and what's New York through and through.

Explore other cities and community remixes in [Slop Cities](https://github.com/zz85/slop-cities).

## License and data

The project code is available under the [MIT License](LICENSE).

Geographic data: NYC Open Data (including [building footprints and heights](https://data.cityofnewyork.us/City-Government/BUILDING/5zhs-2jue) and [tree locations](https://data.cityofnewyork.us/Environment/Forestry-Tree-Points/hn5i-inap)), [MTA subway entrances](https://data.ny.gov/Transportation/MTA-Subway-Entrances-and-Exits-2024/i9wp-a4ja), and © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL). Third-party data and dependencies retain their respective licenses.
