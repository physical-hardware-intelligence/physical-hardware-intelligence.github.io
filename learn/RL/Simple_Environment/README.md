# Policy Gradient on a Slippery Gridworld

## Environment and initial policy

<p align="center">
  <img src="https://github.com/saimaligi/Reinforcement-Learning/raw/assets/gridworld-environment.png" width="400" alt="Gridworld environment">
  <img src="https://github.com/saimaligi/Reinforcement-Learning/raw/assets/gridworld-initial-policy.png" width="400" alt="Initial policy">
</p>

Start bottom-left, goal +10, pits −5, 20% chance of slipping down. The policy starts at 25% for every action.

## The math

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/saimaligi/Reinforcement-Learning/raw/assets/policy_gradient_derivation_dark.png">
  <img src="https://github.com/saimaligi/Reinforcement-Learning/raw/assets/policy_gradient_derivation_light.png" width="700" alt="Policy gradient derivation">
</picture>

## The algorithm (REINFORCE)

```
θ = zeros(3, 4, 4)                       # one logit per cell and action, π(a|s) = softmax(θ[s])

repeat for 10,000 episodes:
    play one episode, store log π(a_t|s_t) and r_t
    G_t = r_t + γ · G_{t+1}               # return from each step, γ = 0.9
    loss = − Σ_t log π(a_t|s_t) · G_t
    one SGD step on θ                     # learning rate 0.01
```

## Results

<p align="center">
  <img src="https://github.com/saimaligi/Reinforcement-Learning/raw/assets/Plot1.png" width="400" alt="Learning curve">
  <img src="https://github.com/saimaligi/Reinforcement-Learning/raw/assets/gridworld-trained-policy.png" width="400" alt="Trained policy">
</p>

| | Value |
|---|---|
| Average return, first 100 episodes | −2.23 |
| Average return, last 1,000 episodes | 3.77 |
| Best possible average return | 3.89 |
| Trained policy reaches the goal | 89.5% |

The agent learns to go **up and around the pits**: a slip only pushes it down, which is harmless on the top row and deadly just above the pits.

## Improvement: REINFORCE with a baseline

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/saimaligi/Reinforcement-Learning/raw/assets/reinforce_baseline_dark.png">
  <img src="https://github.com/saimaligi/Reinforcement-Learning/raw/assets/reinforce_baseline_light.png" width="740" alt="REINFORCE with a baseline">
</picture>
