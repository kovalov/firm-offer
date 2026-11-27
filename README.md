# Firm Offer

Firm Offer is a comparison site for the [Open Agentic Web Challenge](https://cognizant-agenticweb.devpost.com/). It shows a buyer which shops make a firm commitment on stock, price and delivery date before the buyer pays.

Status: design is complete. There is no product code yet.

## The problem

A shop page shows "in stock" and a delivery date. These are not promises. A manager often gives the real answer one to three days later, and sometimes only after the buyer pays.

## How it works

1. The buyer writes what they want, the delivery city, the deadline and the maximum price.
2. The comparison site asks the buyer for consent for each shop. Then it calls the agent network of each shop, on the domain of that shop.
3. The server of each shop checks live stock. If the item is in stock, the server signs an offer with a price, a delivery date and an expiry time. The stock does not change at this step.
4. Code on the comparison site gets each offer and checks the signature. The model does not decide which offer is valid or which offer is best.
5. The site shows each shop in one of three states: confirmed, not confirmed, or out of stock. Any failed check gives "not confirmed".
6. With the consent of the buyer, the site writes the confirmed offers to a public ledger of promises.
7. The buyer selects one shop. Only that shop makes a reservation, in a window that the shop controls.

The deadline and the maximum price of the buyer stay on the comparison site. The shops do not receive them.

## Standards

The sites follow the [Worldwide Agentic Web MVP Profile 0.3](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/worldwide_agentic_web_mvp_spec.md). They use the reference browser runtime from the [contest repository](https://github.com/cognizant-ai-labs/agentic-web).

## License

[Apache License 2.0](LICENSE).
